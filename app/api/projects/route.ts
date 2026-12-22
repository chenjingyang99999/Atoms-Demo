import { NextResponse } from "next/server"
import { repo } from "@/lib/store"

export const dynamic = "force-dynamic"

/** 项目列表（按匿名身份隔离）+ 新建项目 */
export async function GET(req: Request) {
  const uid = req.headers.get("x-uid")
  if (!uid) return NextResponse.json({ error: "缺少匿名身份头 x-uid" }, { status: 400 })
  const projects = await repo.listProjects(uid)
  return NextResponse.json({ projects })
}

export async function POST(req: Request) {
  const uid = req.headers.get("x-uid")
  if (!uid) return NextResponse.json({ error: "缺少匿名身份头 x-uid" }, { status: 400 })
  let body: { title?: string }
  try {
    body = await req.json()
  } catch {
    body = {}
  }
  const project = await repo.createProject(uid, (body.title || "未命名项目").slice(0, 60))
  return NextResponse.json({ project })
}
