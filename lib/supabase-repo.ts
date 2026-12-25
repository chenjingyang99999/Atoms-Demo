import { randomUUID } from "node:crypto"
import type { ChatMessage, Project, Version } from "./types"
import type { Repo } from "./store"

/**
 * Supabase 持久层实现：通过 PostgREST（REST）访问，零额外依赖。
 * 与 SQLite 实现共用同一个 Repo 接口，上层（API 路由）零改动。
 * 配置：SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY（仅服务端环境变量）。
 * 建表脚本见 supabase/schema.sql。
 */

type Row = Record<string, unknown>

function createClient(url: string, key: string) {
  const base = url.replace(/\/+$/, "") + "/rest/v1"
  async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(`${base}/${path}`, {
      ...init,
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        ...(init.headers || {}),
      },
      cache: "no-store",
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`Supabase ${res.status}: ${text.slice(0, 200)}`)
    return (text ? JSON.parse(text) : null) as T
  }
  return { call }
}

const p2j = (r: Row): Project => ({
  id: String(r.id),
  uid: String(r.uid),
  title: String(r.title),
  html: String(r.html ?? ""),
  shareId: (r.share_id as string) ?? null,
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
})

const m2j = (r: Row): ChatMessage => ({
  id: Number(r.id),
  projectId: String(r.project_id),
  role: r.role as ChatMessage["role"],
  content: String(r.content),
  meta: (r.meta as string) ?? null,
  createdAt: Number(r.created_at),
})

const v2j = (r: Row): Version => ({
  id: Number(r.id),
  projectId: String(r.project_id),
  html: String(r.html),
  label: String(r.label),
  createdAt: Number(r.created_at),
})

export function createSupabaseRepo(url: string, key: string): Repo {
  const { call } = createClient(url, key)

  return {
    async listProjects(uid) {
      const rows = await call<Row[]>(`projects?uid=eq.${encodeURIComponent(uid)}&select=*&order=updated_at.desc`)
      return rows.map(p2j)
    },
    async createProject(uid, title) {
      const now = Date.now()
      const row: Project = { id: randomUUID(), uid, title, html: "", shareId: null, createdAt: now, updatedAt: now }
      const rows = await call<Row[]>("projects", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          id: row.id,
          uid,
          title,
          html: "",
          share_id: null,
          created_at: now,
          updated_at: now,
        }),
      })
      return rows[0] ? p2j(rows[0]) : row
    },
    async getProject(id) {
      const rows = await call<Row[]>(`projects?id=eq.${encodeURIComponent(id)}&select=*&limit=1`)
      return rows[0] ? p2j(rows[0]) : null
    },
    async getProjectByShareId(shareId) {
      const rows = await call<Row[]>(`projects?share_id=eq.${encodeURIComponent(shareId)}&select=*&limit=1`)
      return rows[0] ? p2j(rows[0]) : null
    },
    async updateProject(id, patch) {
      const body: Record<string, unknown> = { updated_at: Date.now() }
      if (patch.title !== undefined) body.title = patch.title
      if (patch.html !== undefined) body.html = patch.html
      await call(`projects?id=eq.${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) })
    },
    async setShareId(id, shareId) {
      await call(`projects?id=eq.${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify({ share_id: shareId, updated_at: Date.now() }),
      })
    },
    async deleteProject(id) {
      const enc = encodeURIComponent(id)
      await call(`messages?project_id=eq.${enc}`, { method: "DELETE" })
      await call(`versions?project_id=eq.${enc}`, { method: "DELETE" })
      await call(`projects?id=eq.${enc}`, { method: "DELETE" })
    },
    async addMessage(projectId, role, content, meta) {
      const now = Date.now()
      const rows = await call<Row[]>("messages", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({ project_id: projectId, role, content, meta: meta ?? null, created_at: now }),
      })
      return rows[0] ? m2j(rows[0]) : { id: 0, projectId, role, content, meta: meta ?? null, createdAt: now }
    },
    async listMessages(projectId) {
      const rows = await call<Row[]>(
        `messages?project_id=eq.${encodeURIComponent(projectId)}&select=*&order=id.asc`,
      )
      return rows.map(m2j)
    },
    async addVersion(projectId, html, label) {
      const now = Date.now()
      const rows = await call<Row[]>("versions", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({ project_id: projectId, html, label, created_at: now }),
      })
      return rows[0] ? v2j(rows[0]) : { id: 0, projectId, html, label, createdAt: now }
    },
    async listVersions(projectId) {
      const rows = await call<Row[]>(
        `versions?project_id=eq.${encodeURIComponent(projectId)}&select=*&order=id.desc`,
      )
      return rows.map(v2j)
    },
    async incrementUsage(k) {
      const rows = await call<{ key: string; count: number }[]>(
        `usage?key=eq.${encodeURIComponent(k)}&select=*&limit=1`,
      )
      if (rows[0]) {
        const next = Number(rows[0].count) + 1
        await call(`usage?key=eq.${encodeURIComponent(k)}`, {
          method: "PATCH",
          body: JSON.stringify({ count: next }),
        })
        return next
      }
      await call("usage", { method: "POST", body: JSON.stringify({ key: k, count: 1 }) })
      return 1
    },
    async decrementUsage(k) {
      const rows = await call<{ key: string; count: number }[]>(
        `usage?key=eq.${encodeURIComponent(k)}&select=*&limit=1`,
      )
      if (!rows[0]) return 0
      const next = Math.max(0, Number(rows[0].count) - 1)
      await call(`usage?key=eq.${encodeURIComponent(k)}`, {
        method: "PATCH",
        body: JSON.stringify({ count: next }),
      })
      return next
    },
  }
}
