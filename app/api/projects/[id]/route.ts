import { NextResponse } from "next/server"
import { repo } from "@/lib/store"

export const dynamic = "force-dynamic"

type Ctx = { params: Promise<{ id: string }> }

/** 项目详情：最新 HTML + 消息流 + 版本列表（用于恢复工作台现场） */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params
  const project = await repo.getProject(id)
  if (!project) return NextResponse.json({ error: "项目不存在" }, { status: 404 })
  const [messages, versions] = await Promise.all([repo.listMessages(id), repo.listVersions(id)])
  return NextResponse.json({ project, messages, versions })
}

/** 版本回滚：把某个历史版本的 HTML 设为当前产物 */
export async function PATCH(req: Request, ctx: Ctx) {
  const { id } = await ctx.params
  let body: { html?: string; title?: string }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: "无效的请求体" }, { status: 400 })
  }
  const project = await repo.getProject(id)
  if (!project) return NextResponse.json({ error: "项目不存在" }, { status: 404 })
  if (typeof body.html === "string" && body.html) {
    await repo.updateProject(id, { html: body.html })
    await repo.addVersion(id, body.html, "回滚")
    await repo.addMessage(id, "assistant", "已回滚到指定历史版本。")
  }
  if (typeof body.title === "string" && body.title) {
    await repo.updateProject(id, { title: body.title })
  }
  return NextResponse.json({ ok: true })
}

export async function DELETE(req: Request, ctx: Ctx) {
  const { id } = await ctx.params
  const uid = req.headers.get("x-uid")
  const project = await repo.getProject(id)
  if (!project) return NextResponse.json({ error: "项目不存在" }, { status: 404 })
  if (project.uid !== uid) return NextResponse.json({ error: "只能删除自己的项目" }, { status: 403 })
  await repo.deleteProject(id)
  return NextResponse.json({ ok: true })
}
