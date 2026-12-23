import Link from "next/link"
import { notFound } from "next/navigation"
import { repo } from "@/lib/store"
import { injectMonitor } from "@/lib/html"
import type { ChatMessage } from "@/lib/types"

export const dynamic = "force-dynamic"

/** 只读分享页：无需登录即可看到成品与生成过程回放 */
export default async function SharePage(props: PageProps<"/share/[id]">) {
  const { id } = await props.params
  const project = await repo.getProjectByShareId(id)
  if (!project) notFound()
  const messages = await repo.listMessages(project.id)
  const prompts = messages.filter((m: ChatMessage) => m.role === "user")

  return (
    <div className="mx-auto flex h-screen w-full max-w-6xl flex-col px-6 py-6">
      <header className="mb-4 flex items-center gap-3">
        <div>
          <h1 className="text-lg font-semibold text-zinc-100">{project.title}</h1>
          <p className="text-xs text-zinc-500">
            Atoms Demo 只读分享 · 生成于 {new Date(project.updatedAt).toLocaleString("zh-CN")}
          </p>
        </div>
        <Link
          href="/"
          className="ml-auto rounded-md border border-zinc-700 px-3 py-1.5 text-xs text-zinc-300 hover:border-indigo-500"
        >
          我也做一个 →
        </Link>
      </header>

      <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-zinc-800/70 bg-zinc-900/40 px-3 py-2">
        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-zinc-800/70 px-2.5 py-1 text-[11px] font-medium tracking-wide text-zinc-400">
          <svg viewBox="0 0 24 24" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          </svg>
          提示词回放
        </span>
        {prompts.length === 0 ? (
          <span className="text-xs text-zinc-600">暂无提示词记录</span>
        ) : (
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            {prompts.map((m, i) => (
              <span
                key={m.id}
                title={m.content}
                className="inline-flex min-w-0 max-w-[26rem] items-center gap-1.5 rounded-full border border-zinc-700/50 bg-zinc-800/40 py-1 pl-1.5 pr-3 text-xs text-zinc-300 transition-colors hover:border-indigo-500/50 hover:bg-indigo-500/10 hover:text-zinc-100"
              >
                <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-zinc-700/70 text-[10px] font-semibold text-zinc-300">
                  {i + 1}
                </span>
                <span className="min-w-0 truncate">{m.content}</span>
              </span>
            ))}
          </div>
        )}
      </div>

      <iframe
        srcDoc={injectMonitor(project.html)}
        title={project.title}
        className="flex-1 rounded-xl border border-zinc-800 bg-white"
        sandbox="allow-scripts allow-forms allow-modals allow-popups"
      />
    </div>
  )
}
