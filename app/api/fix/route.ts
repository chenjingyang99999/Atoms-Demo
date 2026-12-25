import { NextResponse } from "next/server"
import { repo } from "@/lib/store"
import { resolveLLM, resolveCustomLLM, FIX_SYSTEM, completeHtml, type ResolvedLLM } from "@/lib/llm"
import { looksLikeHtml, htmlChanged, auditHtml, hashHtml } from "@/lib/html"
import { runHtmlInSandbox } from "@/lib/runtime-check"

export const dynamic = "force-dynamic"
export const maxDuration = 300
export const runtime = "nodejs"

/**
 * 自修复闭环（服务端）：预览 iframe 捕获到运行时错误后调用。
 *
 * 与生成链路一致的验收纪律（防死循环、防越修越坏）：
 * 1. 每轮只做 1 次修复 + 1 次服务端沙箱复验，不做 while 迭代；
 * 2. 只有「问题数严格减少（或通过）且静态审计不变差」才采纳新版本，否则回退保留原版本；
 * 3. 同一版本 + 同一错误指纹只尝试一次（记录在消息元数据里），避免同一问题反复烧 token；
 * 4. 同一项目同时只允许一个修复请求在跑；
 * 5. 前端还有最多 2 轮的硬上限兜底。
 */

/** 进程内并发锁：同一项目同时只允许一个修复请求 */
const inFlight = new Set<string>()

const fingerprintOf = (error: string) => hashHtml(error.replace(/\s+/g, " ").trim().slice(0, 200))

interface FixRecord {
  fingerprint: string
  htmlHash: string
  adopted: boolean
}

/** 从最近消息里找同一版本 + 同一错误是否已尝试过修复 */
async function alreadyTried(projectId: string, htmlHash: string, fingerprint: string): Promise<boolean> {
  try {
    const messages = await repo.listMessages(projectId)
    const recent = messages.slice(-12)
    for (const m of recent) {
      if (!m.meta) continue
      try {
        const meta = JSON.parse(m.meta) as { fix?: FixRecord }
        if (meta.fix && meta.fix.htmlHash === htmlHash && meta.fix.fingerprint === fingerprint) return true
      } catch {
        /* 忽略坏 meta */
      }
    }
    return false
  } catch {
    return false
  }
}

export async function POST(req: Request) {
  let body: { projectId?: string; error?: string; llm?: { provider?: string; baseURL?: string; model?: string; apiKey?: string } }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: "无效的请求体" }, { status: 400 })
  }
  const { projectId, error } = body
  if (!projectId || !error) return NextResponse.json({ error: "缺少 projectId 或 error" }, { status: 400 })

  const project = await repo.getProject(projectId)
  if (!project || !project.html) return NextResponse.json({ error: "项目不存在或尚无产物" }, { status: 404 })

  // 与生成链路一致：用户自配模型优先，否则使用站点默认模型
  const custom = body.llm && typeof body.llm === "object" ? body.llm : null
  let llm: ResolvedLLM
  if (custom && typeof custom.apiKey === "string" && custom.apiKey.trim()) {
    const r = resolveCustomLLM({
      apiKey: custom.apiKey,
      provider: typeof custom.provider === "string" ? custom.provider : undefined,
      baseURL: typeof custom.baseURL === "string" ? custom.baseURL : undefined,
      model: typeof custom.model === "string" ? custom.model : undefined,
    })
    if (!r.ok) return NextResponse.json({ error: r.message, code: r.code }, { status: 400 })
    llm = r.llm
  } else {
    const resolved = await resolveLLM()
    if (!resolved.ok) return NextResponse.json({ error: resolved.message, code: resolved.code }, { status: 503 })
    llm = resolved.llm
  }

  if (inFlight.has(projectId)) {
    return NextResponse.json({ ok: false, error: "该项目正在自动修复中，请稍候", code: "BUSY" }, { status: 409 })
  }
  inFlight.add(projectId)

  const oldHtml = project.html
  const htmlHash = hashHtml(oldHtml)
  const fingerprint = fingerprintOf(error)
  const errText = error.replace(/\s+/g, " ").trim().slice(0, 300)

  try {
    // 去重：同一版本同一错误已经尝试过修复（无论是否成功采纳），不再重复尝试
    if (await alreadyTried(projectId, htmlHash, fingerprint)) {
      return NextResponse.json(
        { ok: false, error: "同一问题已尝试过自动修复但未解决，请手动改稿调整", code: "ALREADY_TRIED" },
        { status: 409 },
      )
    }

    // —— 修复前基线：静态审计 + 服务端沙箱运行 ——
    const baseAudit = auditHtml(oldHtml)
    const baseRuntime = await runHtmlInSandbox(oldHtml)

    // —— 单次修复（不做循环重试）——
    const r = await completeHtml(
      llm,
      FIX_SYSTEM,
      `【报错信息】\n${errText}\n\n【服务端沙箱运行验收发现的问题】\n${
        baseRuntime.problems.length ? baseRuntime.problems.map((x, i) => `${i + 1}. ${x.message}`).join("\n") : "（无）"
      }\n\n【当前完整 HTML】\n${oldHtml}\n\n请针对上述问题修复代码（元素判空、事件绑定、状态更新等），保持原有功能与视觉不变，不要引入任何外部 http(s) 资源，确保所有按钮/输入控件都有真实事件绑定。输出修复后的完整 HTML 文档。`,
      { temperature: 0.2 },
    )
    const candidate = r.html
    if (!looksLikeHtml(candidate)) {
      throw new Error("修复输出不是完整有效的 HTML 文档")
    }
    if (!htmlChanged(oldHtml, candidate)) {
      await repo.addMessage(
        projectId,
        "error",
        `自动修复未生效：模型输出与当前版本一致，已保留原版本。`,
        JSON.stringify({ fix: { fingerprint, htmlHash, adopted: false } } satisfies { fix: FixRecord }),
      )
      return NextResponse.json(
        { ok: false, error: "自动修复未生效（模型输出与当前版本一致），已保留原版本", code: "NOT_ACCEPTED" },
        { status: 422 },
      )
    }

    // —— 修复后复验：静态审计 + 服务端沙箱运行验收 ——
    const candidateAudit = auditHtml(candidate)
    const candidateRuntime = await runHtmlInSandbox(candidate)

    const runtimeBetter = candidateRuntime.ok || candidateRuntime.problems.length < baseRuntime.problems.length
    const auditNotWorse = candidateAudit.issues.length <= baseAudit.issues.length
    const adopted = runtimeBetter && auditNotWorse

    const fixMeta = {
      fix: {
        fingerprint,
        // 记录「本次修复尝试所针对的版本」，同一版本同一错误只尝试一次
        htmlHash,
        candidateHash: hashHtml(candidate),
        adopted,
        before: { runtimeProblems: baseRuntime.problems.length, auditIssues: baseAudit.issues.length },
        after: { runtimeProblems: candidateRuntime.problems.length, auditIssues: candidateAudit.issues.length },
      },
    }

    if (!adopted) {
      // 越修越坏 / 没变好：回退保留原版本，并记录本次尝试用于去重
      await repo.addMessage(
        projectId,
        "error",
        `自动修复未通过服务端沙箱复验（修复前问题 ${baseRuntime.problems.length} 个 → 修复后 ${candidateRuntime.problems.length} 个），已回退保留原版本。`,
        JSON.stringify({ fix: { fingerprint, htmlHash, adopted: false } } satisfies { fix: FixRecord }),
      )
      return NextResponse.json(
        {
          ok: false,
          error: "修复结果未通过服务端沙箱复验，已回退保留原版本",
          code: "NOT_ACCEPTED",
          before: fixMeta.fix.before,
          after: fixMeta.fix.after,
        },
        { status: 422 },
      )
    }

    // —— 采纳：落库 + 记录版本与验收报告 ——
    await repo.updateProject(projectId, { html: candidate })
    await repo.addVersion(projectId, candidate, "自动修复")
    await repo.addMessage(
      projectId,
      "assistant",
      `检测到预览报错并已自动修复，服务端沙箱复验通过：${errText.slice(0, 80)}`,
      JSON.stringify({
        ...fixMeta,
        runtime: candidateRuntime,
      }),
    )
    return NextResponse.json({
      ok: true,
      html: candidate,
      adopted: true,
      runtime: { ok: candidateRuntime.ok, ms: candidateRuntime.ms, problems: candidateRuntime.problems.length },
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return NextResponse.json({ ok: false, error: `自动修复失败：${message}` }, { status: 500 })
  } finally {
    inFlight.delete(projectId)
  }
}
