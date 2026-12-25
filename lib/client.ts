/** 匿名身份（localStorage）+ 统一带 x-uid 头的 fetch 封装 */
export function getUid(): string {
  if (typeof window === "undefined") return ""
  let uid = localStorage.getItem("jotbuild-uid")
  if (!uid) {
    uid = crypto.randomUUID()
    localStorage.setItem("jotbuild-uid", uid)
  }
  return uid
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "x-uid": getUid(),
      ...(init?.headers ?? {}),
    },
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error((data as { error?: string }).error || `请求失败 ${res.status}`), { data })
  return data as T
}
