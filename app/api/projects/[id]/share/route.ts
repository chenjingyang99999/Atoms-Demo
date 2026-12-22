import { NextResponse } from "next/server"
import { randomUUID } from "node:crypto"
import { repo } from "@/lib/store"

export const dynamic = "force-dynamic"

type Ctx = { params: Promise<{ id: string }> }

/** 一键分享：为项目生成只读快照链接（/share/[shareId]） */
export async function POST(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params
  const project = await repo.getProject(id)
  if (!project) return NextResponse.json({ error: "项目不存在" }, { status: 404 })
  if (!project.html) return NextResponse.json({ error: "项目还没有生成产物，无法分享" }, { status: 400 })
  if (!project.shareId) {
    const shareId = randomUUID().slice(0, 12)
    await repo.setShareId(id, shareId)
    return NextResponse.json({ shareId })
  }
  return NextResponse.json({ shareId: project.shareId })
}
