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

      <div className="mb-3 text-xs text-zinc-500">
        提示词回放：
        {prompts.map((m) => (
          <span key={m.id} className="mx-1 inline-block max-w-56 truncate rounded bg-zinc-900 px-2 py-0.5">
            {m.content}
          </span>
        ))}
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
