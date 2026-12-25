import { createRequire } from "node:module"
import { promises as fs } from "node:fs"
import path from "node:path"
import { randomUUID } from "node:crypto"
import type { ChatMessage, Project, Version } from "./types"
import { createSupabaseRepo } from "./supabase-repo"

/**
 * 持久化 repository 层。
 * 当前实现：sql.js（SQLite 编译为 WASM，零原生依赖，任何机器 pnpm install 即可跑）。
 * 切换 Supabase：实现同样的 Repo 接口即可整体替换，上层代码零改动。
 */

interface SqlStatementLike {
  bind(params?: unknown[]): boolean
  step(): boolean
  getAsObject(): Record<string, unknown>
  free(): boolean
}
interface SqlDatabaseLike {
  run(sql: string, params?: unknown[]): void
  exec(sql: string): { columns: string[]; values: unknown[][] }[]
  prepare(sql: string): SqlStatementLike
  export(): Uint8Array
  close(): void
}
type InitSqlJs = (config?: { locateFile?: (file: string) => string }) => Promise<{
  Database: new (data?: Uint8Array) => SqlDatabaseLike
}>

// sql.js 是 CJS+WASM 包，Turbopack 对其静态打包在 dev 下不稳定；
// 用 createRequire 在运行时直接从 node_modules 加载，且仅在真正使用 SQLite 后端时才加载，
// 配置 Supabase 后完全不触碰 sql.js（避免 serverless 平台打包/加载 WASM 的问题）。
function loadSqlJs(): InitSqlJs {
  const nodeRequire = createRequire(path.join(process.cwd(), "package.json")) as unknown as (id: string) => unknown
  return nodeRequire("sql.js") as InitSqlJs
}

export interface Repo {
  listProjects(uid: string): Promise<Project[]>
  createProject(uid: string, title: string): Promise<Project>
  getProject(id: string): Promise<Project | null>
  getProjectByShareId(shareId: string): Promise<Project | null>
  updateProject(id: string, patch: { title?: string; html?: string }): Promise<void>
  setShareId(id: string, shareId: string): Promise<void>
  deleteProject(id: string): Promise<void>
  addMessage(projectId: string, role: ChatMessage["role"], content: string, meta?: string): Promise<ChatMessage>
  listMessages(projectId: string): Promise<ChatMessage[]>
  addVersion(projectId: string, html: string, label: string): Promise<Version>
  listVersions(projectId: string): Promise<Version[]>
  incrementUsage(key: string): Promise<number>
  /** 生成失败/被停止时退回本次计数，保证「每日次数」只统计真实产出 */
  decrementUsage(key: string): Promise<number>
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL,
  title TEXT NOT NULL,
  html TEXT DEFAULT '',
  share_id TEXT UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  meta TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  html TEXT NOT NULL,
  label TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS usage (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_messages_project ON messages(project_id);
CREATE INDEX IF NOT EXISTS idx_projects_uid ON projects(uid);
`

interface StoreState {
  db: SqlDatabaseLike
  persistTimer: NodeJS.Timeout | null
}

const g = globalThis as unknown as { __jotbuildStore?: StoreState }

const DATA_DIR = path.join(process.cwd(), "data")
const DB_FILE = path.join(DATA_DIR, "jotbuild.db")

async function getStore(): Promise<StoreState> {
  if (g.__jotbuildStore) return g.__jotbuildStore
  const initSqlJs = loadSqlJs()
  const SQL = await initSqlJs({
    locateFile: (f: string) => path.join(process.cwd(), "node_modules", "sql.js", "dist", f),
  })
  let data: Buffer | undefined
  try {
    data = await fs.readFile(DB_FILE)
  } catch {
    /* 首次运行，空库 */
  }
  const db = data ? new SQL.Database(new Uint8Array(data)) : new SQL.Database()
  db.exec(SCHEMA)
  const state: StoreState = { db, persistTimer: null }
  g.__jotbuildStore = state
  persist()
  return state
}

/** 导出整个库写入磁盘（sql.js 是内存库，写操作后调用）。生产只读环境会静默降级为纯内存。 */
function persist() {
  const state = g.__jotbuildStore
  if (!state) return
  if (state.persistTimer) clearTimeout(state.persistTimer)
  state.persistTimer = setTimeout(() => {
    const buf = Buffer.from(state.db.export())
    fs.mkdir(DATA_DIR, { recursive: true })
      .then(() => fs.writeFile(DB_FILE, buf))
      .catch(() => {
        /* Vercel 等只读文件系统：降级为内存态，功能仍可用 */
      })
  }, 200)
}

function rows(s: string, params: unknown[] = []): Record<string, unknown>[] {
  const state = g.__jotbuildStore
  if (!state) return []
  const stmt = state.db.prepare(s)
  const out: Record<string, unknown>[] = []
  try {
    stmt.bind(params as never[])
    while (stmt.step()) out.push(stmt.getAsObject() as Record<string, unknown>)
  } finally {
    stmt.free()
  }
  return out
}

function run(s: string, params: unknown[] = []) {
  const state = g.__jotbuildStore
  if (!state) return
  state.db.run(s, params as never[])
  persist()
}

function lastId(): number {
  const state = g.__jotbuildStore!
  const r = state.db.exec("SELECT last_insert_rowid() AS id")
  return Number(r[0]?.values[0]?.[0] ?? 0)
}

const p2j = (r: Record<string, unknown>): Project => ({
  id: String(r.id),
  uid: String(r.uid),
  title: String(r.title),
  html: String(r.html ?? ""),
  shareId: (r.share_id as string) ?? null,
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
})

const m2j = (r: Record<string, unknown>): ChatMessage => ({
  id: Number(r.id),
  projectId: String(r.project_id),
  role: r.role as ChatMessage["role"],
  content: String(r.content),
  meta: (r.meta as string) ?? null,
  createdAt: Number(r.created_at),
})

const v2j = (r: Record<string, unknown>): Version => ({
  id: Number(r.id),
  projectId: String(r.project_id),
  html: String(r.html),
  label: String(r.label),
  createdAt: Number(r.created_at),
})

export const sqliteRepo: Repo = {
  async listProjects(uid) {
    await getStore()
    return rows("SELECT * FROM projects WHERE uid = ? ORDER BY updated_at DESC", [uid]).map(p2j)
  },
  async createProject(uid, title) {
    await getStore()
    const now = Date.now()
    const id = randomUUID()
    run("INSERT INTO projects (id, uid, title, html, share_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?)", [
      id,
      uid,
      title,
      "",
      null,
      now,
      now,
    ])
    return { id, uid, title, html: "", shareId: null, createdAt: now, updatedAt: now }
  },
  async getProject(id) {
    await getStore()
    const r = rows("SELECT * FROM projects WHERE id = ?", [id])[0]
    return r ? p2j(r) : null
  },
  async getProjectByShareId(shareId) {
    await getStore()
    const r = rows("SELECT * FROM projects WHERE share_id = ?", [shareId])[0]
    return r ? p2j(r) : null
  },
  async updateProject(id, patch) {
    await getStore()
    if (patch.title !== undefined) run("UPDATE projects SET title = ?, updated_at = ? WHERE id = ?", [patch.title, Date.now(), id])
    if (patch.html !== undefined) run("UPDATE projects SET html = ?, updated_at = ? WHERE id = ?", [patch.html, Date.now(), id])
  },
  async setShareId(id, shareId) {
    await getStore()
    run("UPDATE projects SET share_id = ?, updated_at = ? WHERE id = ?", [shareId, Date.now(), id])
  },
  async deleteProject(id) {
    await getStore()
    run("DELETE FROM projects WHERE id = ?", [id])
    run("DELETE FROM messages WHERE project_id = ?", [id])
    run("DELETE FROM versions WHERE project_id = ?", [id])
  },
  async addMessage(projectId, role, content, meta) {
    await getStore()
    run("INSERT INTO messages (project_id, role, content, meta, created_at) VALUES (?,?,?,?,?)", [
      projectId,
      role,
      content,
      meta ?? null,
      Date.now(),
    ])
    const id = lastId()
    return { id, projectId, role, content, meta: meta ?? null, createdAt: Date.now() }
  },
  async listMessages(projectId) {
    await getStore()
    return rows("SELECT * FROM messages WHERE project_id = ? ORDER BY id ASC", [projectId]).map(m2j)
  },
  async addVersion(projectId, html, label) {
    await getStore()
    run("INSERT INTO versions (project_id, html, label, created_at) VALUES (?,?,?,?)", [projectId, html, label, Date.now()])
    const id = lastId()
    return { id, projectId, html, label, createdAt: Date.now() }
  },
  async listVersions(projectId) {
    await getStore()
    return rows("SELECT * FROM versions WHERE project_id = ? ORDER BY id DESC", [projectId]).map(v2j)
  },
  async incrementUsage(key) {
    await getStore()
    const cur = rows("SELECT count FROM usage WHERE key = ?", [key])[0]
    const next = Number(cur?.count ?? 0) + 1
    if (cur) run("UPDATE usage SET count = ? WHERE key = ?", [next, key])
    else run("INSERT INTO usage (key, count) VALUES (?,?)", [key, next])
    return next
  },
  async decrementUsage(key) {
    await getStore()
    const cur = rows("SELECT count FROM usage WHERE key = ?", [key])[0]
    if (!cur) return 0
    const next = Math.max(0, Number(cur.count) - 1)
    run("UPDATE usage SET count = ? WHERE key = ?", [next, key])
    return next
  },
}

/**
 * 存储后端选择：
 * - 配置了 SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY → Supabase（Vercel 等 serverless 部署的推荐方式，数据真正持久）；
 * - 否则 → 本地 SQLite 文件（零配置，开箱即用）。
 */
const SUPABASE_URL = process.env.SUPABASE_URL
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY

export const repo: Repo =
  SUPABASE_URL && SUPABASE_KEY ? createSupabaseRepo(SUPABASE_URL, SUPABASE_KEY) : sqliteRepo
