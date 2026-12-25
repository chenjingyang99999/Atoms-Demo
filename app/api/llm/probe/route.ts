import { NextResponse } from "next/server"
import { probeModels } from "@/lib/llm"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"
export const maxDuration = 30

/**
 * 「自动识别」模型：用用户本次填写的 Key 探测厂商与可用模型列表。
 * Key 只在本次请求内存中使用：不落库、不写日志、响应里不回显 Key。
 */
export async function POST(req: Request) {
  let body: { apiKey?: string; provider?: string; baseURL?: string }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ ok: false, message: "无效的请求体" }, { status: 400 })
  }
  const apiKey = typeof body.apiKey === "string" ? body.apiKey : ""
  if (!apiKey.trim()) return NextResponse.json({ ok: false, message: "请先填写 API Key" }, { status: 400 })

  const r = await probeModels({
    apiKey,
    provider: typeof body.provider === "string" ? body.provider : undefined,
    baseURL: typeof body.baseURL === "string" ? body.baseURL : undefined,
  })
  if (!r.ok) return NextResponse.json({ ok: false, message: r.message }, { status: 422 })
  return NextResponse.json(r)
}
