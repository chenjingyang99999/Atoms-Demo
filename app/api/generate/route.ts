import { NextResponse } from "next/server"
import { repo } from "@/lib/store"
import { getClient, model, maxTokens, CODEGEN_SYSTEM, PLAN_SYSTEM, REVISE_SYSTEM, categoryRule } from "@/lib/llm"
import { cleanHtml, looksLikeHtml } from "@/lib/html"
import type { AgentStep, StreamEvent } from "@/lib/types"

export const dynamic = "force-dynamic"
export const maxDuration = 300

function bad(message: string) {
  return NextResponse.json({ error: message }, { status: 400 })
}

export async function POST(req: Request) {
  let body: { projectId?: string; prompt?: string }
  try {
    body = await req.json()
  } catch {
    return bad("无效的请求体")
  }
  const { projectId, prompt } = body
  const uid = req.headers.get("x-uid")
  if (!uid) return bad("缺少匿名身份头 x-uid")
  if (!projectId || typeof prompt !== "string" || !prompt.trim()) return bad("缺少 projectId 或 prompt")

  // —— 成本闸门：按匿名身份 + 自然日计数 ——
  const day = new Date().toISOString().slice(0, 10)
  const limit = Number(process.env.DAILY_LIMIT || 30)
  const count = await repo.incrementUsage(`${uid}:${day}`)
  if (count > limit) {
    return NextResponse.json(
      { error: `今日生成次数已达上限（${limit} 次/天）。为防止公开链接被刷爆的成本闸门，请明天再试。`, code: "RATE_LIMITED" },
      { status: 429 },
    )
  }

  const project = await repo.getProject(projectId)
  if (!project) return bad("项目不存在")
  const revise = project.html.length > 0

  // 密钥闸门：未配置 Key 时诚实报错，而不是渲染假页面
  const client = getClient()
  if (!client) {
    return NextResponse.json(
      {
        error: "服务端未配置 DEEPSEEK_API_KEY。请在 .env.local 填入 DeepSeek Key 后重启（该 Key 只存于服务端，绝不进前端）。",
        code: "NO_KEY",
      },
      { status: 503 },
    )
  }

  // 用户消息立刻落库（中断生成也保留现场）
  await repo.addMessage(projectId, "user", prompt.trim())

  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (e: StreamEvent) => controller.enqueue(encoder.encode(JSON.stringify(e) + "\n"))
      const steps: AgentStep[] = []
      let tokens = 0

      const step = async (key: string, name: string, fn: () => Promise<{ detail?: string; tokens?: number }>) => {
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
      let category = "general"
      let html = ""

      try {
        if (!revise) {
          // —— Agent 步骤 1/2：理解需求 + 制定规划（一次轻量 LLM 调用）——
          await step("understand", "理解需求", async () => {
            const t0 = Date.now()
            const res = await client.chat.completions.create({
              model: model(),
              max_tokens: 300,
              response_format: { type: "json_object" },
              messages: [
                { role: "system", content: PLAN_SYSTEM },
                { role: "user", content: prompt },
              ],
            })
            const t = res.usage?.completion_tokens ?? 0
            const rawJson = res.choices[0]?.message?.content ?? "{}"
            const parsed = JSON.parse(rawJson) as { title?: string; category?: string; plan?: string[] }
            if (parsed.title) title = parsed.title
            if (parsed.category && ["landing", "tool", "game", "general"].includes(parsed.category)) category = parsed.category
            if (Array.isArray(parsed.plan)) plan = parsed.plan.slice(0, 5)
            return { detail: `识别为「${category}」类需求 · ${title}`, tokens: t }
          })

          await step("plan", "制定计划", async () => ({
            detail: plan.length ? plan.join(" → ") : "结构 → 样式 → 交互 → 自测",
            tokens: 0,
          }))

          // —— Agent 步骤 3：编写代码 ——
          await step("code", "编写代码", async () => {
            const res = await client.chat.completions.create({
              model: model(),
              max_tokens: maxTokens(),
              messages: [
                { role: "system", content: CODEGEN_SYSTEM + "\n\n" + categoryRule(category) },
                {
                  role: "user",
                  content: `用户需求：${prompt}\n\n执行你刚才制定的计划：${plan.join("；")}。\n现在输出完整 HTML 文档。`,
                },
              ],
            })
            const t = (res.usage?.completion_tokens ?? 0) + (res.usage?.prompt_tokens ?? 0)
            html = cleanHtml(res.choices[0]?.message?.content ?? "")
            return { detail: `${t} tokens`, tokens: t }
          })
        } else {
          // —— 增量改稿路径 ——
          await step("understand", "理解改稿指令", async () => ({
            detail: prompt.trim().slice(0, 40),
            tokens: 0,
          }))
          await step("code", "增量修改现有代码", async () => {
            const res = await client.chat.completions.create({
              model: model(),
              max_tokens: maxTokens(),
              messages: [
                { role: "system", content: REVISE_SYSTEM },
                {
                  role: "user",
                  content: `【当前完整 HTML】\n${project.html}\n\n【用户改稿指令】\n${prompt}\n\n输出修改后的完整 HTML 文档。`,
                },
              ],
            })
            const t = (res.usage?.completion_tokens ?? 0) + (res.usage?.prompt_tokens ?? 0)
            html = cleanHtml(res.choices[0]?.message?.content ?? "")
            return { detail: `${t} tokens`, tokens: t }
          })
        }

        if (!looksLikeHtml(html)) {
          throw new Error("模型未返回有效的 HTML 文档（缺少 <!DOCTYPE html> 或 </html>）")
        }

        // —— Agent 步骤 4：自检 ——
        await step("verify", "产物自检", async () => {
          const ok = looksLikeHtml(html) && html.length > 500
          if (!ok) throw new Error("产物过于简短，判定为生成失败")
          return { detail: `✓ 结构完整，${(html.length / 1024).toFixed(1)} KB 自包含 HTML；预览端还有运行时错误监控兜底`, tokens: 0 }
        })

        // —— 落库 ——
        await repo.updateProject(projectId, { html, title })
        await repo.addVersion(projectId, html, revise ? "改稿" : "初始版本")
        const assistant = await repo.addMessage(projectId, "assistant", `已生成「${title}」，可在右侧预览中体验与继续改稿。`, JSON.stringify({ steps, tokens }))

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
        const message = err instanceof Error ? err.message : String(err)
        send({ type: "error", message: `生成失败：${message}` })
        await repo.addMessage(projectId, "error", `生成失败：${message}`, undefined)
      } finally {
        controller.close()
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
