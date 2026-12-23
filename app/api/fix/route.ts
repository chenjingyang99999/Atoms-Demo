import { NextResponse } from "next/server"
import { repo } from "@/lib/store"
import { getClient, FIX_SYSTEM, completeHtml } from "@/lib/llm"
import { looksLikeHtml } from "@/lib/html"

export const dynamic = "force-dynamic"
export const maxDuration = 300

/**
 * 自修复闭环（服务端）：预览 iframe 捕获到运行时错误后调用。
 * 客户端控制最多 2 轮；每轮只做最小修复。
 */
export async function POST(req: Request) {
  let body: { projectId?: string; error?: string }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: "无效的请求体" }, { status: 400 })
  }
  const { projectId, error } = body
  if (!projectId || !error) return NextResponse.json({ error: "缺少 projectId 或 error" }, { status: 400 })

  const project = await repo.getProject(projectId)
  if (!project || !project.html) return NextResponse.json({ error: "项目不存在或尚无产物" }, { status: 404 })

  const client = getClient()
  if (!client) return NextResponse.json({ error: "服务端未配置 DEEPSEEK_API_KEY", code: "NO_KEY" }, { status: 503 })

  try {
    const r = await completeHtml(
      client,
      FIX_SYSTEM,
      `【报错信息】\n${error}\n\n【当前完整 HTML】\n${project.html}\n\n请先修复上述报错，并确保：所有按钮/输入控件都有真实事件绑定、不引入任何外部 http(s) 资源、输出完整可运行的完整 HTML 文档。`,
      { temperature: 0.2 },
    )
    const html = r.html
    if (!looksLikeHtml(html)) throw new Error("修复输出不是有效 HTML")
    await repo.updateProject(projectId, { html })
    await repo.addVersion(projectId, html, "自动修复")
    await repo.addMessage(projectId, "assistant", `检测到预览报错并已自动修复：${error.slice(0, 80)}`)
    return NextResponse.json({ ok: true, html })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return NextResponse.json({ ok: false, error: `自动修复失败：${message}` }, { status: 500 })
  }
}
