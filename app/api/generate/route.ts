import { NextResponse } from "next/server"
import { repo } from "@/lib/store"
import { chatCompletion, CODEGEN_SYSTEM, PLAN_SYSTEM, REVISE_SYSTEM, FIX_SYSTEM, categoryRule, completeHtml } from "@/lib/llm"
import { resolveSelectedLLM, type ModelRequestBody } from "@/lib/model-selection"
import { looksLikeHtml, htmlChanged, auditHtml } from "@/lib/html"
import { runHtmlInSandbox, type RuntimeReport } from "@/lib/runtime-check"
import type { AgentStep, StreamEvent } from "@/lib/types"

export const dynamic = "force-dynamic"
export const maxDuration = 300
export const runtime = "nodejs"

function bad(message: string) {
  return NextResponse.json({ error: message }, { status: 400 })
}

/** 解析规划阶段的 JSON 输出：不同模型可能包代码围栏或夹杂解释文字，尽量容错 */
function parsePlanJson(raw: string): { title?: string; category?: string; plan?: string[] } {
  const tryParse = (s: string): { title?: string; category?: string; plan?: string[] } | null => {
    try {
      const v = JSON.parse(s) as unknown
      return v && typeof v === "object" ? (v as { title?: string; category?: string; plan?: string[] }) : null
    } catch {
      return null
    }
  }
  const direct = tryParse(raw)
  if (direct) return direct
  const block = raw.match(/\{[\s\S]*\}/)
  if (block) {
    const parsed = tryParse(block[0])
    if (parsed) return parsed
  }
  return {}
}

export async function POST(req: Request) {
  let body: ModelRequestBody & { projectId?: string; prompt?: string }
  try {
    body = await req.json()
  } catch {
    return bad("无效的请求体")
  }
  const { projectId, prompt } = body
  const uid = req.headers.get("x-uid")
  if (!uid) return bad("缺少匿名身份头 x-uid")
  if (!projectId || typeof prompt !== "string" || !prompt.trim()) return bad("缺少 projectId 或 prompt")

  const project = await repo.getProject(projectId)
  if (!project) return bad("项目不存在")
  const revise = project.html.length > 0

  // —— 模型选择：内置模型（服务端 Key）/ 用户自定义模型（Key 随本次请求临时进入内存）——
  const selected = await resolveSelectedLLM(body)
  if (!selected.ok) {
    const status = selected.code === "NO_BUILTIN" ? 503 : 400
    return NextResponse.json({ error: selected.message, code: selected.code }, { status })
  }
  const llm = selected.llm
  const builtin = selected.builtin
  const modelDisplay = builtin ? `${builtin.label}（${builtin.providerLabel} / ${builtin.model}）` : `${llm.providerLabel} / ${llm.model}`

  // —— 成本闸门：只对内置模型按「匿名身份 + 自然日 + 模型」分别计数；用户自配 Key 不占站长额度 ——
  let usageKey: string | null = null
  if (builtin) {
    const day = new Date().toISOString().slice(0, 10)
    const limit = builtin.dailyLimit || Number(process.env.DAILY_LIMIT || 30)
    usageKey = `${uid}:${day}:${builtin.id}`
    const count = await repo.incrementUsage(usageKey)
    if (count > limit) {
      return NextResponse.json(
        {
          error: `今日内置模型「${builtin.label}」的免费次数已用完（每人每天 ${limit} 次，次日重置）。这是你个人的每日免费次数达到上限，不是生成服务故障；可以切换其他内置模型，或在「模型设置」中填写自己的 API Key 继续使用。`,
          code: "RATE_LIMITED",
        },
        { status: 429 },
      )
    }
  }

  // 取历史用户指令，供多轮改稿保持上下文一致
  const history = await repo.listMessages(projectId)
  const priorPrompts = history
    .filter((m) => m.role === "user")
    .slice(-5)
    .map((m) => m.content.replace(/\s+/g, " ").trim().slice(0, 100))
    .filter(Boolean)

  // 用户消息立刻落库（中断生成也保留现场）
  await repo.addMessage(projectId, "user", prompt.trim())

  // 客户端点「停止」会中断请求：立刻标记取消，停止后续 LLM 调用、事件推送与落库
  const signal = req.signal
  let cancelled = signal.aborted
  const onAbort = () => {
    cancelled = true
  }
  if (!cancelled) signal.addEventListener("abort", onAbort)
  const ensureAlive = () => {
    if (cancelled) {
      const e = new Error("用户已停止生成")
      e.name = "UserAborted"
      throw e
    }
  }

  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (e: StreamEvent) => {
        if (cancelled) return
        try {
          controller.enqueue(encoder.encode(JSON.stringify(e) + "\n"))
        } catch {
          // 连接已断开（用户停止）：后续步骤与落库都不再执行
          cancelled = true
        }
      }
      const steps: AgentStep[] = []
      let tokens = 0
      // 是否产出了保存下来的产物；未产出（失败/超时/手动停止）时退回本次内置模型计数，保证每日次数只统计真实生成
      let saved = false

      const step = async (key: string, name: string, fn: () => Promise<{ detail?: string; tokens?: number }>) => {
        ensureAlive()
        const t0 = Date.now()
        const s: AgentStep = { key, name, status: "running" }
        steps.push(s)
        send({ type: "step", step: s })
        try {
          const r = await fn()
          s.status = "done"
          s.detail = r.detail
          s.tokens = r.tokens
          s.ms = Date.now() - t0
          tokens += r.tokens ?? 0
          send({ type: "step", step: s })
        } catch (err) {
          s.status = "failed"
          s.detail = err instanceof Error ? err.message : String(err)
          s.ms = Date.now() - t0
          send({ type: "step", step: s })
          throw err
        }
      }

      let title = project.title
      let plan: string[] = []
      let runtimeReport: RuntimeReport | null = null
      let category = "general"
      let html = ""

      try {
        if (!revise) {
          // —— Agent 步骤 1/2：理解需求 + 制定规划（一次轻量 LLM 调用）——
          await step("understand", "理解需求", async () => {
            const t0 = Date.now()
            const res = await chatCompletion(
              llm,
              {
                model: llm.model,
                max_tokens: Math.min(llm.maxTokens, 800),
                response_format: { type: "json_object" },
                messages: [
                  { role: "system", content: PLAN_SYSTEM },
                  { role: "user", content: prompt },
                ],
              },
              signal,
            )
            const t = res.usage?.completion_tokens ?? 0
            const rawJson = res.choices[0]?.message?.content ?? "{}"
            const parsed = parsePlanJson(rawJson)
            if (parsed.title) title = parsed.title
            if (parsed.category && ["landing", "tool", "game", "general"].includes(parsed.category)) category = parsed.category
            if (Array.isArray(parsed.plan)) plan = parsed.plan.slice(0, 5)
            return { detail: `识别为「${category}」类需求 · ${title} · ${modelDisplay}`, tokens: t }
          })

          await step("plan", "制定计划", async () => ({
            detail: plan.length ? plan.join(" → ") : "结构 → 样式 → 交互 → 自测",
            tokens: 0,
          }))

          // —— Agent 步骤 3：编写代码 ——
          await step("code", "编写代码", async () => {
            const r = await completeHtml(
              llm,
              CODEGEN_SYSTEM + "\n\n" + categoryRule(category),
              `用户需求：${prompt}\n\n执行你刚才制定的计划：${plan.join("；")}。\n现在输出完整 HTML 文档。`,
              { signal },
            )
            const t = r.tokens
            html = r.html
            return { detail: `${t} tokens`, tokens: t }
          })
        } else {
          // —— 增量改稿路径 ——
          const oldHtml = project.html
          const historyBlock = priorPrompts.length
            ? `【此前已提交的修改指令（仅供保持上下文一致，不要重复执行）】\n${priorPrompts.map((p) => `- ${p}`).join("\n")}\n\n`
            : ""
          await step("understand", "理解改稿指令", async () => ({
            detail: prompt.trim().slice(0, 40),
            tokens: 0,
          }))
          await step("code", "增量修改现有代码", async () => {
            const buildUser = (extra: string) =>
              `${historyBlock}【当前完整 HTML】\n${oldHtml}\n\n【本轮修改指令】\n${prompt.trim()}\n\n${extra}输出修改后的完整 HTML 文档。`
            const r1 = await completeHtml(llm, REVISE_SYSTEM, buildUser(""), { signal })
            let t = r1.tokens
            let candidate = r1.html
            if (!htmlChanged(oldHtml, candidate)) {
              // 模型原样返回旧版本：升级为强制重写（更高随机性 + 强约束），确保多轮改稿真的生效
              const r2 = await completeHtml(
                llm,
                `${REVISE_SYSTEM}\n\n【强制重写】你上一次的输出与旧版本完全相同，属于失败。本次必须实际修改代码并产生可验证的差异，必要时重写相关区块甚至整页。`,
                buildUser(
                  "注意：你上一次输出的 HTML 与旧版本完全一致，这是严格禁止的。这次必须把本轮指令要求的变化真正写进代码里（至少修改对应结构/样式/脚本），并保证改完之后所有交互依然可用。\n\n",
                ),
                { temperature: 0.7, signal },
              )
              t += r2.tokens
              candidate = r2.html
              if (!htmlChanged(oldHtml, candidate)) {
                throw new Error("改稿未生效：模型连续两次输出与旧版本一致，请重试或换一种更明确的改法描述")
              }
            }
            html = candidate
            return { detail: `${t} tokens`, tokens: t }
          })
        }

        if (!looksLikeHtml(html)) {
          throw new Error("模型未返回有效的 HTML 文档（缺少 <!DOCTYPE html> 或 </html>）")
        }

        // —— Agent 步骤 4：产物自检（结构 + 外链 + 服务端沙箱实际运行验收，不通过自动修复）——
        await step("verify", "产物自检", async () => {
          // 改稿可能只做局部微调（文档本身就很短），因此改稿路径只校验结构合法性
          const minLen = revise ? 200 : 500
          if (!looksLikeHtml(html) || html.length <= minLen) throw new Error("产物过于简短或不完整，判定为生成失败")
          let audit = auditHtml(html)
          let repairTokens = 0
          let repaired = false
          if (!audit.ok) {
            try {
              const beforeIssues = audit.issues.length
              const fix = await completeHtml(
                llm,
                FIX_SYSTEM,
                `【自动检查发现的问题】\n${audit.issues.map((x, i) => `${i + 1}. ${x}`).join("\n")}\n\n` +
                  (revise ? `【本轮用户修改指令（必须保留其效果）】\n${prompt.trim()}\n\n` : "") +
                  `【当前完整 HTML】\n${html}\n\n请逐条修复上述问题：移除外链资源并改为内联实现；为未绑定事件的按钮/链接补齐真实交互或移除无用控件；保持原有功能、视觉${revise ? "以及本轮用户要求的修改" : ""}不变。输出修复后的完整 HTML 文档。`,
                { temperature: 0.2, signal },
              )
              repairTokens = fix.tokens
              if (looksLikeHtml(fix.html) && fix.html.length > minLen && (!revise || htmlChanged(project.html, fix.html))) {
                const candidateAudit = auditHtml(fix.html)
                // 只接受问题数严格减少的修复结果，避免越修越差
                if (candidateAudit.issues.length < beforeIssues) {
                  html = fix.html
                  audit = candidateAudit
                  repaired = true
                }
              }
            } catch {
              /* 修复调用失败时保留原产物，在自检详情中标注问题 */
            }
          }

          // —— 服务端沙箱运行验收：真实执行产物脚本、采集异常、点击冒烟 ——
          ensureAlive()
          let runtime = await runHtmlInSandbox(html)
          let runtimeRepaired = false
          if (!runtime.ok) {
            try {
              ensureAlive()
              const fix = await completeHtml(
                llm,
                FIX_SYSTEM,
                `【服务端沙箱运行验收发现的问题】\n${runtime.problems.map((x, i) => `${i + 1}. ${x.message}`).join("\n")}\n\n` +
                  (revise ? `【本轮用户修改指令（必须保留其效果）】\n${prompt.trim()}\n\n` : "") +
                  `【当前完整 HTML】\n${html}\n\n请针对上述运行时错误修复代码（元素判空、事件绑定、状态更新等），保持功能与视觉不变，禁止引入任何外部资源。输出修复后的完整 HTML 文档。`,
                { temperature: 0.2, signal },
              )
              repairTokens += fix.tokens
              if (looksLikeHtml(fix.html) && fix.html.length > minLen && (!revise || htmlChanged(project.html, fix.html))) {
                const candidate = fix.html
                const candidateAudit = auditHtml(candidate)
                const candidateRuntime = await runHtmlInSandbox(candidate)
                // 采纳条件：运行时问题严格减少（或通过），且静态审计不退化，且有实质改动
                const runtimeBetter =
                  candidateRuntime.ok || candidateRuntime.problems.length < runtime.problems.length
                const auditNotWorse = candidateAudit.issues.length <= audit.issues.length
                if (runtimeBetter && auditNotWorse && htmlChanged(html, candidate)) {
                  html = candidate
                  audit = candidateAudit
                  runtime = candidateRuntime
                  runtimeRepaired = true
                }
              }
            } catch {
              /* 修复失败则保留原始验收结论 */
            }
          }

          const summary = [`✓ 结构完整，${(html.length / 1024).toFixed(1)} KB 自包含 HTML`]
          if (!audit.issues.some((x) => x.includes("外部资源"))) summary.push("无外链，断网可运行")
          if (audit.buttons > 0 && !audit.issues.some((x) => x.includes("无响应") || x.includes("事件绑定"))) {
            summary.push(`交互控件 ${audit.buttons} 个均已绑定事件`)
          }
          if (repaired) summary.push("已按静态检查自动修复")
          summary.push(
            `${runtime.ok ? "沙箱运行验收通过" : "沙箱运行仍有问题"}（${runtime.ms}ms，交互冒烟 ${runtime.checks.filter((c) => c.ok).length}/${runtime.checks.length}）`,
          )
          if (runtimeRepaired) summary.push("已按运行时错误自动修复并复验")
          if (!runtime.ok) summary.push(runtime.problems.map((p) => p.message).join("；").slice(0, 100))
          if (audit.issues.length) summary.push(`静态提示：${audit.issues.join("；").slice(0, 80)}`)
          runtimeReport = runtime
          // —— 验收闸门：静态审计或服务端沙箱运行验收未通过，拒绝保存错误产物 ——
          const gateIssues = [...audit.issues, ...runtime.problems.map((p) => p.message)]
          if (gateIssues.length) {
            throw new Error(
              `产物未通过服务端验收（${gateIssues.length} 项问题），已拒绝保存：${gateIssues.slice(0, 3).join("；")}`,
            )
          }
          return { detail: summary.join("；"), tokens: repairTokens }
        })

        // —— 落库（用户已停止则不保存，避免刷新后凭空出现产物）——
        ensureAlive()
        await repo.updateProject(projectId, { html, title })
        saved = true
        await repo.addVersion(projectId, html, revise ? "改稿" : "初始版本")
        const assistant = await repo.addMessage(projectId, "assistant", `已生成「${title}」，可在右侧预览中体验与继续改稿。`, JSON.stringify({ steps, tokens, runtime: runtimeReport }))

        send({
          type: "result",
          html,
          title,
          projectId,
          steps,
          tokens,
          messageId: assistant.id,
        })
      } catch (err) {
        // 用户主动停止：不写错误消息、不回传事件
        if (cancelled) return
        const message = err instanceof Error ? err.message : String(err)
        send({
          type: "error",
          message: `生成失败：${message}`,
          code: err instanceof Error && err.name === "LLMError" ? "LLM_ERROR" : undefined,
        })
        await repo.addMessage(projectId, "error", `生成失败：${message}`, undefined)
      } finally {
        if (usageKey && !saved) {
          try {
            await repo.decrementUsage(usageKey)
          } catch {
            /* 回退计数失败不影响主流程 */
          }
        }
        signal.removeEventListener("abort", onAbort)
        try {
          controller.close()
        } catch {
          /* 连接已关闭 */
        }
      }
    },
  })

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache",
    },
  })
}
