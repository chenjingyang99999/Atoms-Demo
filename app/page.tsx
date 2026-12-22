"use client"

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import Link from "next/link"
import { api, getUid } from "@/lib/client"
import type { Project } from "@/lib/types"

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

  useEffect(() => {
    getUid()
    api<{ projects: Project[] }>("/api/projects")
      .then((r) => setProjects(r.projects))
      .catch(() => setProjects([]))
      .finally(() => setLoading(false))
  }, [])

  async function start(prompt: string) {
    if (!prompt.trim() || busy) return
    setBusy(true)
    try {
      const { project } = await api<{ project: Project }>("/api/projects", {
        method: "POST",
        body: JSON.stringify({ title: prompt.trim().slice(0, 24) }),
      })
      router.push(`/project/${project.id}?q=${encodeURIComponent(prompt)}`)
    } catch (e) {
      alert(e instanceof Error ? e.message : "创建项目失败")
      setBusy(false)
    }
  }

  async function remove(id: string) {
    if (!confirm("删除该项目及其所有历史？")) return
    await api(`/api/projects/${id}`, { method: "DELETE" })
    setProjects((p) => p.filter((x) => x.id !== id))
  }

  return (
    <div className="mx-auto w-full max-w-5xl px-6 py-12">
      {/* Hero */}
      <header className="mb-10">
        <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-zinc-700 bg-zinc-900/60 px-3 py-1 text-xs text-zinc-400">
          <span className="h-1.5 w-1.5 rounded-full bg-indigo-400" />
          Agent · 规划 → 生成 → 沙箱预览 → 自修复
        </div>
        <h1 className="text-4xl font-bold tracking-tight text-zinc-100">
         Atoms Demo
        </h1>
        <p className="mt-2 max-w-xl text-zinc-400">
          一句话描述你想要的应用，智能体会拆解需求、规划步骤、生成可运行的网页并在沙箱中实时预览。
          支持多轮改稿、自动修复运行时错误，项目自动保存。
        </p>
        {/* 快速开始 */}
        <div className="mt-6 flex gap-2">
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && start(draft)}
            placeholder="描述你想做的应用，例如：做一个团队投票看板…"
            className="flex-1 rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-3 text-sm outline-none placeholder:text-zinc-600 focus:border-indigo-500"
          />
          <button
            onClick={() => start(draft)}
            disabled={busy || !draft.trim()}
            className="rounded-lg bg-indigo-500 px-5 py-3 text-sm font-medium text-white transition hover:bg-indigo-400 disabled:opacity-40"
          >
            {busy ? "创建中…" : "开始创建"}
          </button>
        </div>
      </header>

      {/* 示例模板 */}
      <section className="mb-12">
        <h2 className="mb-3 text-sm font-semibold text-zinc-500">一次点击，立即体验</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {TEMPLATES.map((t) => (
            <button
              key={t.title}
              onClick={() => start(t.prompt)}
              disabled={busy}
              className="group rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 text-left transition hover:border-indigo-500/60 hover:bg-zinc-900 disabled:opacity-50"
            >
              <div className="text-2xl">{t.emoji}</div>
              <div className="mt-2 font-medium text-zinc-200">{t.title}</div>
              <div className="mt-1 text-xs text-zinc-500">{t.desc}</div>
              <div className="mt-3 text-xs text-indigo-400 opacity-0 transition group-hover:opacity-100">
                用这个示例开始 →
              </div>
            </button>
          ))}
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
                  <button onClick={() => remove(p.id)} className="ml-auto text-zinc-600 hover:text-red-400">
                    删除
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <footer className="mt-16 border-t border-zinc-900 pt-6 text-xs text-zinc-600">
        Next.js + DeepSeek + SQLite(sql.js) · 生成产物运行于 sandbox iframe · 无需注册
      </footer>
    </div>
  )
}
