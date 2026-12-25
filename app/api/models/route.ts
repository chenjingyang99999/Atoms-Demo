import { NextResponse } from "next/server"
import { publicBuiltinModels } from "@/lib/builtin-models"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

/**
 * 返回站点内置模型列表（含每个模型的展示名、标签、说明、每日限额，绝不含任何 Key）。
 * 内置模型由站点管理员在 jotbuild.models.json 中声明，并会自动同步厂商最新模型列表。
 * 用户自配模型只存在浏览器本地，不经过这个接口。
 */
export async function GET(req: Request) {
  let refresh = false
  try {
    refresh = new URL(req.url).searchParams.get("refresh") === "1"
  } catch {
    /* 忽略非法 URL */
  }
  const data = await publicBuiltinModels({ refresh })
  return NextResponse.json(data)
}
