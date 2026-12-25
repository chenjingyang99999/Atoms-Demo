"use client"

import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import Link from "next/link"
import { api, getUid } from "@/lib/client"
import { useModels } from "@/lib/use-models"
import type { Project } from "@/lib/types"
import Toast, { type ToastData } from "@/components/Toast"
import ConfirmDialog from "@/components/ConfirmDialog"
import ModelSettings from "@/components/ModelSettings"
import ModelSelector from "@/components/ModelSelector"

const TEMPLATES = [
  {
    emoji: "🍅",
    title: "番茄工作钟",
    desc: "计时器 + 任务清单 + 今日统计",
    prompt: "做一个番茄工作法计时器：25 分钟专注 / 5 分钟休息自动切换，带任务清单和今日完成的番茄数统计，数据刷新不丢。",
  },
  {
    emoji: "🚀",
    title: "AI 产品落地页",
    desc: "深色科技风 + 定价表 + 滚动动效",
    prompt: "做一个深色科技风的 AI 写作助手产品落地页：导航锚点、hero 大标题与 CTA、三个特性卡片、用户评价、三档定价表、页脚，带滚动渐入动效。",
  },
  {
    emoji: "🐍",
    title: "贪吃蛇小游戏",
    desc: "键盘操作 + 计分 + 最高分",
    prompt: "做一个贪吃蛇游戏：方向键和触屏都能操作，计分、速度随长度提升、游戏结束可重开，最高分持久化保存。",
  },
  {
    emoji: "💰",
    title: "月度记账本",
    desc: "收支记录 + 分类统计图表",
    prompt: "做一个简洁的月度记账本：添加收入/支出（金额、分类、备注）、按分类汇总的占比条形图、本月结余，localStorage 持久化。",
  },
  {
    emoji: "⏱️",
    title: "多人倒计时器",
    desc: "演讲计时 + 预设场景",
    prompt: "做一个演讲倒计时器：预设 3/5/10 分钟场景、倒计时结束全屏闪烁提醒、可暂停重置、窗口标题同步剩余时间。",
  },
]

function timeAgo(ts: number): string {
  const diff = Date.now() - ts
  const m = Math.floor(diff / 60000)
  if (m < 1) return "刚刚"
  if (m < 60) return `${m} 分钟前`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} 小时前`
  return `${Math.floor(h / 24)} 天前`
}

export default function HomePage() {
  const router = useRouter()
  const [draft, setDraft] = useState("")
  const [projects, setProjects] = useState<Project[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  /** 当前正在创建的入口（模板标题 / "input"），用于按钮级 loading 反馈 */
  const [pendingKey, setPendingKey] = useState<string | null>(null)
  const [toast, setToast] = useState<ToastData | null>(null)
  const [confirmTarget, setConfirmTarget] = useState<Project | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const deletingRef = useRef(false)
  // —— 模型：内置模型（服务端）与自定义模型（浏览器本地）——
  const modelManager = useModels()
  const [showModelSettings, setShowModelSettings] = useState(false)
  const customModelCount = modelManager.providers.reduce((n, p) => n + p.models.length, 0)

  useEffect(() => {
    getUid()
    api<{ projects: Project[] }>("/api/projects")
      .then((r) => setProjects(r.projects))
      .catch(() => setProjects([]))
      .finally(() => setLoading(false))
  }, [])

  // 提示条自动消失
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 3500)
    return () => clearTimeout(t)
  }, [toast])

  async function start(prompt: string, key?: string) {
    if (!prompt.trim() || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setPendingKey(key ?? "input")
    try {
      const { project } = await api<{ project: Project }>("/api/projects", {
        method: "POST",
        body: JSON.stringify({ title: prompt.trim().slice(0, 24) }),
      })
      router.push(`/project/${project.id}?q=${encodeURIComponent(prompt)}`)
    } catch (e) {
      setToast({ text: `创建失败：${e instanceof Error ? e.message : "请稍后重试"}`, kind: "error" })
      busyRef.current = false
      setBusy(false)
      setPendingKey(null)
    }
  }

  function askDelete(p: Project) {
    if (deletingRef.current || busyRef.current) return
    setConfirmTarget(p)
  }

  async function confirmDelete() {
    const target = confirmTarget
    if (!target || deletingRef.current) return
    deletingRef.current = true
    setDeletingId(target.id)
    try {
      await api(`/api/projects/${target.id}`, { method: "DELETE" })
      setProjects((prev) => prev.filter((x) => x.id !== target.id))
      setConfirmTarget(null)
      setToast({ text: `已删除项目「${target.title}」`, kind: "success" })
    } catch (e) {
      setToast({ text: `删除失败：${e instanceof Error ? e.message : "请稍后重试"}`, kind: "error" })
    } finally {
      deletingRef.current = false
      setDeletingId(null)
    }
  }

  return (
    <div className="mx-auto w-full max-w-5xl px-6 py-12">
      {/* Hero */}
      <header className="mb-10">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-2 rounded-full border border-zinc-700 bg-zinc-900/60 px-3 py-1 text-xs text-zinc-400">
            <span className="h-1.5 w-1.5 rounded-full bg-indigo-400" />
            Agent · 规划 → 生成 → 沙箱预览 → 自修复
          </div>
          <button
            type="button"
            onClick={() => setShowModelSettings(true)}
            className="inline-flex items-center gap-1.5 rounded-full border border-zinc-700 bg-zinc-900/60 px-3 py-1 text-xs text-zinc-300 transition hover:border-indigo-500 hover:text-indigo-300"
            title="查看内置模型 / 添加你自己的大模型 API Key，在对话框上方切换模型"
          >
            ⚙ 模型设置
            {customModelCount > 0 && (
              <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] text-indigo-300">{customModelCount}</span>
            )}
          </button>
        </div>
        <h1 className="text-4xl font-bold tracking-tight text-zinc-100">
         Jotbuild
        </h1>
        <p className="mt-2 max-w-xl text-zinc-400">
          一句话描述你想要的应用，智能体会拆解需求、规划步骤、生成可运行的网页并在沙箱中实时预览。
          支持多轮改稿、自动修复运行时错误，项目自动保存。
        </p>
        <p className="mt-2 text-xs text-zinc-500">
          支持内置模型（免配置）与自定义模型：点右上角「⚙ 模型设置」添加你自己的 API Key（只保存在你的浏览器），
          在输入框旁的模型选择器里随时切换。
        </p>
        {/* 快速开始 */}
        <div className="mt-6 flex flex-wrap gap-2">
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault()
                start(draft, "input")
              }
            }}
            placeholder="描述你想做的应用，例如：做一个团队投票看板…"
            className="min-w-[220px] flex-1 rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-3 text-sm outline-none transition placeholder:text-zinc-600 focus:border-indigo-500 disabled:opacity-50"
          />
          <ModelSelector
            manager={modelManager}
            onManage={() => setShowModelSettings(true)}
            disabled={busy}
            className="w-[210px] shrink-0 [&>button]:py-3"
          />
          <button
            onClick={() => start(draft, "input")}
            disabled={busy || !draft.trim()}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-500 px-5 py-3 text-sm font-medium text-white transition hover:bg-indigo-400 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy && pendingKey === "input" && (
              <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/30 border-t-white" />
            )}
            {busy ? (pendingKey === "input" ? "创建中…" : "处理中…") : "开始创建"}
          </button>
        </div>
      </header>

      {/* 示例模板 */}
      <section className="mb-12">
        <h2 className="mb-3 text-sm font-semibold text-zinc-500">一次点击，立即体验</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {TEMPLATES.map((t) => {
            const pending = busy && pendingKey === t.title
            return (
              <button
                key={t.title}
                onClick={() => start(t.prompt, t.title)}
                disabled={busy}
                className={`group relative rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 text-left transition hover:border-indigo-500/60 hover:bg-zinc-900 active:scale-[0.99] disabled:cursor-not-allowed ${
                  pending ? "border-indigo-500/70 bg-zinc-900" : busy ? "opacity-45" : ""
                }`}
              >
                <div className="text-2xl">{t.emoji}</div>
                <div className="mt-2 font-medium text-zinc-200">{t.title}</div>
                <div className="mt-1 text-xs text-zinc-500">{t.desc}</div>
                <div className="mt-3 flex items-center gap-1.5 text-xs text-indigo-400">
                  {pending ? (
                    <>
                      <span className="h-3 w-3 animate-spin rounded-full border-2 border-indigo-400/30 border-t-indigo-400" />
                      正在创建…
                    </>
                  ) : (
                    <span className="opacity-0 transition group-hover:opacity-100">用这个示例开始 →</span>
                  )}
                </div>
              </button>
            )
          })}
        </div>
      </section>

      {/* 我的项目 */}
      <section>
        <h2 className="mb-3 text-sm font-semibold text-zinc-500">我的项目（无需注册，匿名身份自动保存）</h2>
        {loading ? (
          <div className="rounded-xl border border-zinc-800 p-8 text-center text-sm text-zinc-500">加载中…</div>
        ) : projects.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-800 p-8 text-center text-sm text-zinc-600">
            还没有项目 —— 从上方示例开始你的第一次生成。
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {projects.map((p) => (
              <div key={p.id} className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
                <Link href={`/project/${p.id}`} className="block">
                  <div className="font-medium text-zinc-200">{p.title}</div>
                  <div className="mt-1 text-xs text-zinc-500">
                    {p.html ? `${(p.html.length / 1024).toFixed(1)} KB 产物` : "尚未生成"} · {timeAgo(p.updatedAt)}
                  </div>
                </Link>
                <div className="mt-3 flex gap-3 text-xs">
                  <Link href={`/project/${p.id}`} className="text-indigo-400 hover:underline">
                    继续改稿
                  </Link>
                  {p.shareId && (
                    <Link href={`/share/${p.shareId}`} className="text-zinc-500 hover:underline">
                      分享页
                    </Link>
                  )}
                  <button
                    onClick={() => askDelete(p)}
                    disabled={deletingId === p.id || busy}
                    className="ml-auto inline-flex items-center gap-1 text-zinc-500 transition hover:text-red-400 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {deletingId === p.id && (
                      <span className="h-2.5 w-2.5 animate-spin rounded-full border border-red-400/40 border-t-red-400" />
                    )}
                    {deletingId === p.id ? "删除中…" : "删除"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <footer className="mt-16 border-t border-zinc-900 pt-6 text-xs text-zinc-600">
        Next.js + DeepSeek + Supabase / SQLite · 生成产物运行于 sandbox iframe · 无需注册
      </footer>

      <Toast toast={toast} />
      <ModelSettings
        open={showModelSettings}
        onClose={() => setShowModelSettings(false)}
        manager={modelManager}
      />
      <ConfirmDialog
        open={!!confirmTarget}
        title={`删除项目「${confirmTarget?.title ?? ""}」？`}
        description="删除后该项目、对话记录与所有历史版本都会被移除，且无法恢复。"
        confirmText="删除项目"
        danger
        loading={!!deletingId}
        onConfirm={confirmDelete}
        onCancel={() => {
          if (!deletingRef.current) setConfirmTarget(null)
        }}
      />
    </div>
  )
}
