"use client"

import { useState } from "react"
import type { AgentStep } from "@/lib/types"

const ICON: Record<AgentStep["status"], string> = {
  running: "○",
  done: "✓",
  failed: "✕",
  skipped: "–",
}

const COLOR: Record<AgentStep["status"], string> = {
  running: "text-indigo-400",
  done: "text-emerald-400",
  failed: "text-red-400",
  skipped: "text-zinc-500",
}

/** 左栏的 Agent 执行步骤时间线（智能体驱动的直接证据） */
export default function AgentTimeline({ steps }: { steps: AgentStep[] }) {
  const [open, setOpen] = useState(true)
  const [openStep, setOpenStep] = useState<string | null>(null)
  if (!steps.length) return null
  const totalMs = steps.reduce((a, s) => a + (s.ms ?? 0), 0)
  const totalTokens = steps.reduce((a, s) => a + (s.tokens ?? 0), 0)

  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 text-xs">
      <button
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-zinc-400 transition hover:bg-zinc-800/40"
      >
        <span className="font-semibold text-zinc-300">智能体执行</span>
        <span className="text-zinc-600">
          {steps.filter((s) => s.status === "done").length}/{steps.length} 步
          {totalMs ? ` · ${(totalMs / 1000).toFixed(1)}s` : ""}
          {totalTokens ? ` · ${totalTokens} tokens` : ""}
        </span>
        <span className="ml-auto">{open ? "收起" : "展开"}</span>
      </button>
      {open && (
        <ol className="space-y-1 px-3 pb-3">
          {steps.map((s, i) => (
            <li key={s.key + i} className="step-in">
              <button
                onClick={() => setOpenStep(openStep === s.key + i ? null : s.key + i)}
                className="flex w-full items-center gap-2 rounded py-0.5 text-left transition hover:text-zinc-200"
              >
                <span className={`${COLOR[s.status]} ${s.status === "running" ? "jotbuild-pulse" : ""} w-3`}>
                  {ICON[s.status]}
                </span>
                <span className="text-zinc-300">{s.name}</span>
                {s.ms !== undefined && s.status !== "running" && (
                  <span className="text-zinc-600">{(s.ms / 1000).toFixed(1)}s</span>
                )}
                {s.detail && <span className="ml-auto truncate text-zinc-600">{s.detail.slice(0, 30)}</span>}
              </button>
              {openStep === s.key + i && s.detail && (
                <div className="ml-5 mt-1 whitespace-pre-wrap rounded bg-zinc-950 px-3 py-2 text-zinc-400">
                  {s.detail}
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
