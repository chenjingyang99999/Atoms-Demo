"use client"

import { useState } from "react"
import { providerLabel } from "@/lib/providers"
import { builtinKey, describeSelection, userKey } from "@/lib/model-config"
import type { ModelsManager } from "@/lib/use-models"

interface Props {
  manager: ModelsManager
  onManage: () => void
  disabled?: boolean
  className?: string
}

function badgeClass(badge?: string): string {
  if (!badge) return ""
  const b = badge.toLowerCase()
  if (b.includes("pro") || b.includes("max")) return "bg-violet-500/15 text-violet-300"
  if (b.includes("flash") || b.includes("lite") || b.includes("mini")) return "bg-emerald-500/15 text-emerald-300"
  return "bg-zinc-700/60 text-zinc-300"
}

/** 对话框 / 首页共用的模型选择器：分组展示「内置模型」与「我的模型」 */
export default function ModelSelector({ manager, onManage, disabled, className }: Props) {
  const [open, setOpen] = useState(false)
  const desc = describeSelection(manager.selection)
  const userItems = manager.providers.flatMap((p) =>
    p.models.filter((m) => m.enabled).map((m) => ({ provider: p, entry: m, key: userKey(p.id, m.id) })),
  )
  const activeKey = manager.selection?.key ?? ""
  const hasAny = manager.builtins.length > 0 || userItems.length > 0

  return (
    <div className={`relative ${className ?? ""}`}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        className={`flex w-full items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs transition disabled:cursor-not-allowed disabled:opacity-50 ${
          hasAny
            ? "border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-indigo-500"
            : "border-amber-700/60 bg-amber-950/20 text-amber-300 hover:border-amber-500"
        }`}
        title="选择本次生成使用的模型"
      >
        <span className="shrink-0 text-zinc-500">模型</span>
        <span className="truncate font-medium">{desc ? desc.title : manager.loading ? "加载中…" : "未配置模型"}</span>
        {desc?.badge && (
          <span className={`shrink-0 rounded px-1 py-0.5 text-[10px] ${badgeClass(desc.badge)}`}>{desc.badge}</span>
        )}
        <span className="ml-auto shrink-0 text-zinc-500">▾</span>
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="absolute bottom-full left-0 z-20 mb-1 max-h-80 w-full min-w-[300px] overflow-y-auto rounded-lg border border-zinc-700 bg-zinc-950 p-1 shadow-2xl">
            {/* 内置模型 */}
            <div className="px-2 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-wide text-zinc-500">
              内置模型
            </div>
            {manager.builtins.length === 0 ? (
              <div className="px-2 pb-1.5 text-[11px] text-zinc-600">站点暂未配置内置模型</div>
            ) : (
              manager.builtins.map((b) => {
                const k = builtinKey(b.id)
                const active = activeKey === k
                return (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => {
                      manager.select(k)
                      setOpen(false)
                    }}
                    className={`flex w-full flex-col rounded-md px-2 py-1.5 text-left text-xs transition hover:bg-zinc-800 ${
                      active ? "bg-indigo-950/40" : ""
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-zinc-200">{b.label}</span>
                      {b.badge && (
                        <span className={`shrink-0 rounded px-1 py-0.5 text-[10px] ${badgeClass(b.badge)}`}>{b.badge}</span>
                      )}
                      <span className="ml-auto shrink-0 text-[10px] text-zinc-600">每日 {b.dailyLimit} 次</span>
                      {active && <span className="shrink-0 text-[10px] text-indigo-400">✓ 当前</span>}
                    </div>
                    <div className="truncate text-[10px] text-zinc-500">
                      {b.providerLabel} / {b.model}
                      {b.source === "auto" ? " · 自动同步" : ""}
                    </div>
                  </button>
                )
              })
            )}

            {/* 我的模型 */}
            <div className="mt-1 border-t border-zinc-800 px-2 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wide text-zinc-500">
              我的模型
            </div>
            {userItems.length === 0 ? (
              <div className="px-2 pb-1.5 text-[11px] text-zinc-600">还没有自定义模型，点下方「管理模型」添加</div>
            ) : (
              userItems.map(({ provider, entry, key }) => {
                const active = activeKey === key
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      manager.select(key)
                      setOpen(false)
                    }}
                    className={`flex w-full flex-col rounded-md px-2 py-1.5 text-left text-xs transition hover:bg-zinc-800 ${
                      active ? "bg-indigo-950/40" : ""
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-zinc-200">{entry.model}</span>
                      {!provider.persisted && (
                        <span className="shrink-0 rounded bg-amber-500/15 px-1 py-0.5 text-[10px] text-amber-400">仅本次会话</span>
                      )}
                      {active && <span className="ml-auto shrink-0 text-[10px] text-indigo-400">✓ 当前</span>}
                    </div>
                    <div className="truncate text-[10px] text-zinc-500">
                      {provider.name || providerLabel(provider.provider)}
                      {provider.baseURL ? ` · ${provider.baseURL}` : ""}
                    </div>
                  </button>
                )
              })
            )}

            <div className="my-1 border-t border-zinc-800" />
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                onManage()
              }}
              className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs text-indigo-300 transition hover:bg-zinc-800"
            >
              ⚙ 管理模型 / 添加模型…
            </button>
          </div>
        </>
      )}
    </div>
  )
}
