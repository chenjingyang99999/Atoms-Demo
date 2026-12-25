import { NextResponse } from "next/server"
import { resolveLLM } from "@/lib/llm"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

/**
 * 返回站点默认模型是否可用（只返回厂商与模型名，绝不下发 Key）。
 * 用户自配模型只存在浏览器本地，由前端直接读取，不经过这个接口。
 */
export async function GET() {
  const r = await resolveLLM()
  if (!r.ok) {
    return NextResponse.json({ serverDefault: { available: false } })
  }
  return NextResponse.json({
    serverDefault: {
      available: true,
      provider: r.llm.provider,
      providerLabel: r.llm.providerLabel,
      model: r.llm.model,
    },
  })
}
