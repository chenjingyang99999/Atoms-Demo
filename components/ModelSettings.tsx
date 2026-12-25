"use client"

import { useEffect, useRef, useState } from "react"
import { PROVIDERS, findProvider, providerLabel } from "@/lib/providers"
import {
  clearProviders,
  maskKey,
  mergeProviderModels,
  removeProvider,
  saveProvider,
  setEntryEnabled,
  updateProvider,
  userKey,
  type UserProviderConfig,
} from "@/lib/model-config"
import type { ModelsManager } from "@/lib/use-models"

interface Props {
  open: boolean
  onClose: () => void
  manager: ModelsManager
}

type ProbeOk = { ok: true; provider: string; providerLabel: string; baseURL: string; models: string[]; suggested: string }
type ProbeResponse = ProbeOk | { ok: false; message: string }

function badgeClass(badge?: string): string {
  if (!badge) return ""
  const b = badge.toLowerCase()
  if (b.includes("pro") || b.includes("max")) return "bg-violet-500/15 text-violet-300"
  if (b.includes("flash") || b.includes("lite") || b.includes("mini")) return "bg-emerald-500/15 text-emerald-300"
  return "bg-zinc-700/60 text-zinc-300"
}

function parseManualModels(text: string): string[] {
  return [...new Set(text.split(/[,，\n]/).map((s) => s.trim()).filter(Boolean))]
}

export default function ModelSettings({ open, onClose, manager }: Props) {
  const [tab, setTab] = useState<"builtin" | "custom">("builtin")
  const [msg, setMsg] = useState<{ kind: "ok" | "err" | "info"; text: string } | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)

  // —— 添加自定义服务商表单 ——
  const [showAdd, setShowAdd] = useState(false)
  const [fProvider, setFProvider] = useState("auto")
  const [fKey, setFKey] = useState("")
  const [fBase, setFBase] = useState("")
  const [fName, setFName] = useState("")
  const [fPersist, setFPersist] = useState(true)
  const [fShowKey, setFShowKey] = useState(false)
  const [fManual, setFManual] = useState("")
  const [probed, setProbed] = useState<ProbeOk | null>(null)
  const [checked, setChecked] = useState<string[]>([])
  const [probing, setProbing] = useState(false)
  const probingRef = useRef(false)

  // —— 已有服务商卡片的操作状态 ——
  const [refreshingId, setRefreshingId] = useState<string | null>(null)
  const [addModelFor, setAddModelFor] = useState<string | null>(null)
  const [addModelText, setAddModelText] = useState("")
  const wasOpen = useRef(false)

  useEffect(() => {
    if (open && !wasOpen.current) {
      setMsg(null)
      setConfirmClear(false)
      setShowAdd(false)
      setTab(manager.builtins.length > 0 ? "builtin" : "custom")
    }
    wasOpen.current = open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  useEffect(() => {
    if (!msg) return
    const t = setTimeout(() => setMsg(null), 6000)
    return () => clearTimeout(t)
  }, [msg])

  if (!open) return null

  const activePreset = findProvider(fProvider)
  const userModelCount = manager.providers.reduce((n, p) => n + p.models.length, 0)

  function resetForm() {
    setFProvider("auto")
    setFKey("")
    setFBase("")
    setFName("")
    setFPersist(true)
    setFShowKey(false)
    setFManual("")
    setProbed(null)
    setChecked([])
  }

  async function probeNewProvider() {
    if (probingRef.current) return
    if (!fKey.trim()) {
      setMsg({ kind: "err", text: "请先填写 API Key 再点「自动识别」" })
      return
    }
    probingRef.current = true
    setProbing(true)
    setMsg({ kind: "info", text: "正在识别厂商与可用模型…" })
    try {
      const res = await fetch("/api/llm/probe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          apiKey: fKey.trim(),
          provider: fProvider === "auto" ? undefined : fProvider,
          baseURL: fBase.trim() || undefined,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as ProbeResponse
      if (!res.ok || !data.ok) {
        setProbed(null)
        setChecked([])
        setMsg({ kind: "err", text: ("message" in data && data.message) || "识别失败，请检查 Key 或手动选择厂商" })
        return
      }
      setProbed(data)
      if (data.provider === "compatible") setFBase(data.baseURL)
      setFProvider(data.provider)
      if (!fName.trim()) setFName(data.providerLabel)
      setChecked(data.suggested ? [data.suggested] : data.models.length ? [data.models[0]] : [])
      setMsg({
        kind: "ok",
        text: `已识别：${data.providerLabel}，共 ${data.models.length} 个可用模型${data.models.length > 1 ? "，请在下方勾选要启用的模型" : ""}`,
      })
    } catch (e) {
      setMsg({ kind: "err", text: `识别请求失败：${e instanceof Error ? e.message : "请稍后重试"}` })
    } finally {
      probingRef.current = false
      setProbing(false)
    }
  }

  function toggleChecked(model: string) {
    setChecked((prev) => (prev.includes(model) ? prev.filter((m) => m !== model) : [...prev, model]))
  }

  function saveNewProvider() {
    const key = fKey.trim()
    if (!key) {
      setMsg({ kind: "err", text: "请填写 API Key" })
      return
    }
    const names = [...new Set([...checked, ...parseManualModels(fManual)])]
    if (!names.length) {
      setMsg({ kind: "err", text: "请先点「自动识别」并勾选模型，或在「手动添加模型名」里填写模型名" })
      return
    }
    const provider = fProvider
    const baseURL = fBase.trim() || undefined
    if (provider === "auto") {
      setMsg({ kind: "err", text: "请先点「自动识别」确认厂商，或手动选择具体厂商 / 填写 Base URL" })
      return
    }
    if (provider === "compatible" && !baseURL) {
      setMsg({ kind: "err", text: "自定义 OpenAI 兼容接口需要填写 Base URL" })
      return
    }
    const cfg = saveProvider(
      {
        name: fName.trim() || undefined,
        provider,
        baseURL,
        apiKey: key,
        models: names.map((m) => ({ model: m, enabled: true })),
      },
      fPersist,
    )
    manager.reloadProviders()
    manager.select(userKey(cfg.id, cfg.models[0].id))
    resetForm()
    setShowAdd(false)
    setMsg({
      kind: "ok",
      text: `已保存「${cfg.name}」（${cfg.models.length} 个模型），已切换到 ${cfg.models[0].model}。${fPersist ? "Key 已保存在本浏览器。" : "Key 仅本次会话有效，关闭标签页即清除。"}`,
    })
  }

  function toggleEntry(providerId: string, entryId: string, enabled: boolean) {
    setEntryEnabled(providerId, entryId, enabled)
    manager.reloadProviders()
  }

  function deleteEntry(providerId: string, entryId: string) {
    const p = manager.providers.find((x) => x.id === providerId)
    if (!p) return
    const models = p.models.filter((m) => m.id !== entryId)
    if (!models.length) {
      removeProvider(providerId)
      manager.reloadProviders()
      setMsg({ kind: "info", text: "已删除该服务商的最后一个模型，凭证配置一并移除" })
      return
    }
    updateProvider(providerId, { models })
    manager.reloadProviders()
  }

  function addManualEntry(providerId: string) {
    const text = addModelText.trim()
    if (!text) return
    const { cfg, added } = mergeProviderModels(providerId, parseManualModels(text))
    if (!added.length) {
      setMsg({ kind: "info", text: "该模型已在列表中" })
      setAddModelText("")
      setAddModelFor(null)
      return
    }
    if (cfg) {
      // 手动添加的模型直接启用
      updateProvider(providerId, {
        models: cfg.models.map((m) => (added.includes(m.model) ? { ...m, enabled: true } : m)),
      })
    }
    manager.reloadProviders()
    setAddModelText("")
    setAddModelFor(null)
    setMsg({ kind: "ok", text: `已添加并启用模型：${added.join("、")}` })
  }

  async function refreshProviderModels(p: UserProviderConfig) {
    if (refreshingId) return
    setRefreshingId(p.id)
    try {
      const res = await fetch("/api/llm/probe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          apiKey: p.apiKey,
          provider: p.provider === "auto" ? undefined : p.provider,
          baseURL: p.baseURL || undefined,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as ProbeResponse
      if (!res.ok || !data.ok) {
        setMsg({ kind: "err", text: `刷新失败：${("message" in data && data.message) || "请检查 Key 是否有效"}` })
        return
      }
      const { added } = mergeProviderModels(p.id, data.models || [])
      manager.reloadProviders()
      setMsg({
        kind: "ok",
        text: added.length
          ? `已同步「${p.name}」：发现 ${added.length} 个新模型（默认未启用，请在卡片里勾选启用）`
          : `已同步「${p.name}」：没有发现新模型`,
      })
    } catch (e) {
      setMsg({ kind: "err", text: `刷新失败：${e instanceof Error ? e.message : "请稍后重试"}` })
    } finally {
      setRefreshingId(null)
    }
  }

  function deleteProvider(p: UserProviderConfig) {
    removeProvider(p.id)
    manager.reloadProviders()
    setMsg({ kind: "info", text: `已删除「${p.name}」及其本地保存的 Key` })
  }

  function doClearAll() {
    if (!confirmClear) {
      setConfirmClear(true)
      return
    }
    clearProviders()
    manager.reloadProviders()
    setConfirmClear(false)
    setMsg({ kind: "info", text: "已清除本浏览器保存的全部自定义模型与 Key" })
  }

  async function syncBuiltins() {
    if (manager.refreshing) return
    const r = await manager.refreshBuiltins(true)
    if (r.ok) {
      setMsg({ kind: "ok", text: `已同步厂商最新模型，当前共 ${r.count ?? 0} 个内置模型` })
    } else {
      setMsg({ kind: "err", text: r.message || "同步失败，请稍后重试" })
    }
  }

  const inputCls =
    "w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-200 outline-none transition placeholder:text-zinc-600 focus:border-indigo-500 disabled:opacity-50"
  const labelCls = "mb-1 block text-[11px] font-medium text-zinc-400"
  const tabCls = (active: boolean) =>
    `border-b-2 px-3 py-2 text-xs transition ${
      active ? "border-indigo-500 text-indigo-300" : "border-transparent text-zinc-500 hover:text-zinc-300"
    }`

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={onClose}>
      <div
        className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-zinc-700 bg-zinc-950 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3">
          <div>
            <div className="text-sm font-semibold text-zinc-100">模型设置</div>
            <div className="text-[11px] text-zinc-500">内置模型免配置直接用；也可以添加自己的大模型，在对话框上方随时切换</div>
          </div>
          <button
            onClick={onClose}
            className="rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
            title="关闭"
          >
            ✕
          </button>
        </div>

        {/* 标签页 */}
        <div className="flex gap-1 border-b border-zinc-800 px-4">
          <button type="button" onClick={() => setTab("builtin")} className={tabCls(tab === "builtin")}>
            内置模型（{manager.builtins.length}）
          </button>
          <button type="button" onClick={() => setTab("custom")} className={tabCls(tab === "custom")}>
            自定义模型（{userModelCount}）
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {/* 安全说明 */}
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2.5 text-[11px] leading-relaxed text-zinc-400">
            <span className="font-medium text-zinc-300">Key 安全说明：</span>
            内置模型由站点提供，Key 只存在服务端、不会下发；
            你自己填的 API Key 只保存在当前浏览器（localStorage / sessionStorage），
            <span className="text-zinc-300">不写入 Jotbuild 数据库、不写日志、不回显</span>
            ，仅在你使用该模型时随 HTTPS 请求临时传给服务端调用模型。公共电脑建议取消「记住在此浏览器」或使用后删除。
          </div>

          {msg && (
            <div
              className={`rounded-lg border px-3 py-2 text-xs ${
                msg.kind === "ok"
                  ? "border-emerald-900/60 bg-emerald-950/40 text-emerald-300"
                  : msg.kind === "err"
                    ? "border-red-900/60 bg-red-950/40 text-red-300"
                    : "border-zinc-800 bg-zinc-900/60 text-zinc-400"
              }`}
            >
              {msg.text}
            </div>
          )}

          {/* ============ 内置模型 ============ */}
          {tab === "builtin" && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500">
                <span>
                  由站点提供与计费，所有访客可直接使用
                  {manager.syncedAt ? ` · 最近同步 ${new Date(manager.syncedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}` : ""}
                </span>
                <button
                  type="button"
                  onClick={syncBuiltins}
                  disabled={manager.refreshing}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 px-2.5 py-1 text-xs text-zinc-300 transition hover:border-indigo-500 hover:text-indigo-300 disabled:cursor-not-allowed disabled:opacity-50"
                  title="重新拉取厂商最新模型列表"
                >
                  {manager.refreshing && (
                    <span className="h-3 w-3 animate-spin rounded-full border-2 border-indigo-400/30 border-t-indigo-400" />
                  )}
                  {manager.refreshing ? "同步中…" : "⟳ 同步厂商最新模型"}
                </button>
              </div>

              {manager.builtins.length === 0 ? (
                <div className="rounded-lg border border-dashed border-zinc-800 px-3 py-4 text-xs leading-relaxed text-zinc-500">
                  站点暂未配置内置模型。
                  <br />
                  站长可在 <span className="font-mono text-zinc-400">jotbuild.models.json</span> 中声明内置模型并在 .env 配置对应厂商 Key；
                  访客也可以切到「自定义模型」添加自己的 API Key 使用。
                </div>
              ) : (
                <div className="space-y-2">
                  {manager.builtins.map((b) => (
                    <div key={b.id} className="rounded-lg border border-zinc-800 bg-zinc-900/40 px-3 py-2.5">
                      <div className="flex items-center gap-2">
                        <span className="text-sm text-zinc-200">{b.label}</span>
                        {b.badge && (
                          <span className={`rounded px-1.5 py-0.5 text-[10px] ${badgeClass(b.badge)}`}>{b.badge}</span>
                        )}
                        {b.source === "auto" && (
                          <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-300">自动同步</span>
                        )}
                        <span className="ml-auto text-[11px] text-zinc-500">每日 {b.dailyLimit} 次</span>
                      </div>
                      {b.description && <div className="mt-1 text-[11px] text-zinc-500">{b.description}</div>}
                      <div className="mt-1 text-[10px] text-zinc-600">
                        {b.providerLabel} / {b.model}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ============ 自定义模型 ============ */}
          {tab === "custom" && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs text-zinc-400">
                  我的服务商（{manager.providers.length}）· 一个 Key 可以启用多个模型
                </span>
                {manager.providers.length > 0 && (
                  <button
                    type="button"
                    onClick={doClearAll}
                    onMouseLeave={() => setConfirmClear(false)}
                    className="text-[11px] text-zinc-500 transition hover:text-red-400"
                  >
                    {confirmClear ? "再点一次确认清除全部" : "清除全部"}
                  </button>
                )}
              </div>

              {manager.providers.length === 0 ? (
                <div className="rounded-lg border border-dashed border-zinc-800 px-3 py-3 text-xs text-zinc-600">
                  还没有自定义模型。点下方「＋ 添加模型服务商」填一个 Key，自动识别后可勾选多个模型（如 Pro 和 Flash 一起启用）。
                </div>
              ) : (
                <div className="space-y-2">
                  {manager.providers.map((p) => (
                    <div key={p.id} className="rounded-lg border border-zinc-800 bg-zinc-900/40 px-3 py-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-sm text-zinc-200">{p.name || providerLabel(p.provider)}</span>
                            {!p.persisted && (
                              <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-400">
                                仅本次会话
                              </span>
                            )}
                          </div>
                          <div className="truncate text-[11px] text-zinc-500">
                            {providerLabel(p.provider)}
                            {p.baseURL ? ` · ${p.baseURL}` : ""} · Key {maskKey(p.apiKey)}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => refreshProviderModels(p)}
                          disabled={refreshingId === p.id}
                          className="inline-flex items-center gap-1 rounded border border-zinc-700 px-2 py-1 text-[11px] text-zinc-300 transition hover:border-indigo-500 hover:text-indigo-300 disabled:cursor-not-allowed disabled:opacity-50"
                          title="重新拉取该厂商最新模型列表"
                        >
                          {refreshingId === p.id && (
                            <span className="h-2.5 w-2.5 animate-spin rounded-full border border-indigo-400/40 border-t-indigo-400" />
                          )}
                          {refreshingId === p.id ? "同步中…" : "⟳ 刷新模型"}
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteProvider(p)}
                          className="rounded px-2 py-1 text-[11px] text-zinc-500 transition hover:bg-red-950/40 hover:text-red-400"
                        >
                          删除
                        </button>
                      </div>

                      {/* 模型列表：逐个启停 */}
                      <div className="mt-2 space-y-1">
                        {p.models.map((m) => (
                          <div key={m.id} className="flex items-center gap-2 rounded bg-zinc-950/50 px-2 py-1">
                            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-xs">
                              <input
                                type="checkbox"
                                checked={m.enabled}
                                onChange={(e) => toggleEntry(p.id, m.id, e.target.checked)}
                                className="accent-indigo-500"
                              />
                              <span className={`truncate font-mono ${m.enabled ? "text-zinc-200" : "text-zinc-600"}`}>
                                {m.model}
                              </span>
                            </label>
                            <button
                              type="button"
                              onClick={() => deleteEntry(p.id, m.id)}
                              className="rounded px-1.5 py-0.5 text-[11px] text-zinc-600 transition hover:bg-red-950/40 hover:text-red-400"
                              title="删除该模型"
                            >
                              ×
                            </button>
                          </div>
                        ))}
                      </div>

                      {/* 手动给该服务商加模型 */}
                      {addModelFor === p.id ? (
                        <div className="mt-2 flex gap-2">
                          <input
                            value={addModelText}
                            onChange={(e) => setAddModelText(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault()
                                addManualEntry(p.id)
                              }
                            }}
                            placeholder="模型名，如 deepseek-chat（多个用逗号分隔）"
                            className="flex-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs font-mono text-zinc-200 outline-none focus:border-indigo-500"
                          />
                          <button
                            type="button"
                            onClick={() => addManualEntry(p.id)}
                            disabled={!addModelText.trim()}
                            className="rounded border border-zinc-700 px-2 py-1 text-[11px] text-zinc-300 transition hover:border-indigo-500 hover:text-indigo-300 disabled:opacity-40"
                          >
                            添加
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setAddModelFor(null)
                              setAddModelText("")
                            }}
                            className="rounded px-2 py-1 text-[11px] text-zinc-500 hover:text-zinc-300"
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setAddModelFor(p.id)
                            setAddModelText("")
                          }}
                          className="mt-1.5 text-[11px] text-indigo-400 transition hover:text-indigo-300"
                        >
                          ＋ 手动添加模型
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {!showAdd ? (
                <button
                  type="button"
                  onClick={() => {
                    setShowAdd(true)
                    setMsg(null)
                  }}
                  className="w-full rounded-lg border border-dashed border-zinc-700 px-3 py-2.5 text-xs text-zinc-300 transition hover:border-indigo-500 hover:text-indigo-300"
                >
                  ＋ 添加模型服务商（填 Key 自动识别模型）
                </button>
              ) : (
                <section className="rounded-lg border border-zinc-800 bg-zinc-900/30 p-4">
                  <div className="mb-3 flex items-center justify-between">
                    <span className="text-xs font-semibold text-zinc-400">添加模型服务商</span>
                    <button
                      type="button"
                      onClick={() => {
                        setShowAdd(false)
                        resetForm()
                      }}
                      className="text-[11px] text-zinc-500 hover:text-zinc-300"
                    >
                      收起
                    </button>
                  </div>
                  <div className="space-y-3">
                    <div>
                      <label className={labelCls} htmlFor="ms-provider">
                        厂商
                      </label>
                      <select
                        id="ms-provider"
                        value={fProvider}
                        onChange={(e) => {
                          setFProvider(e.target.value)
                          setProbed(null)
                          setChecked([])
                          setMsg(null)
                        }}
                        className={inputCls}
                      >
                        <option value="auto">自动识别（推荐，粘贴 Key 后点「自动识别」）</option>
                        {PROVIDERS.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className={labelCls} htmlFor="ms-key">
                        API Key
                      </label>
                      <div className="flex gap-2">
                        <div className="relative flex-1">
                          <input
                            id="ms-key"
                            type={fShowKey ? "text" : "password"}
                            value={fKey}
                            onChange={(e) => setFKey(e.target.value)}
                            placeholder={activePreset?.keyPlaceholder || "粘贴你的 API Key"}
                            autoComplete="off"
                            spellCheck={false}
                            className={`${inputCls} pr-14 font-mono`}
                          />
                          <button
                            type="button"
                            onClick={() => setFShowKey((v) => !v)}
                            className="absolute right-2 top-1/2 -translate-y-1/2 rounded px-1.5 py-0.5 text-[11px] text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-300"
                          >
                            {fShowKey ? "隐藏" : "显示"}
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={probeNewProvider}
                          disabled={probing || !fKey.trim()}
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-zinc-700 px-3 py-2 text-xs text-zinc-300 transition hover:border-indigo-500 hover:text-indigo-300 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          {probing && (
                            <span className="h-3 w-3 animate-spin rounded-full border-2 border-indigo-400/30 border-t-indigo-400" />
                          )}
                          {probing ? "识别中…" : "自动识别"}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className={labelCls} htmlFor="ms-base">
                        Base URL（可选，仅自定义 / 中转 / 本地模型时填写）
                      </label>
                      <input
                        id="ms-base"
                        value={fBase}
                        onChange={(e) => setFBase(e.target.value)}
                        placeholder={activePreset?.baseURL || "https://your-api.example.com/v1（本地 Ollama 支持 http://localhost）"}
                        autoComplete="off"
                        spellCheck={false}
                        className={`${inputCls} font-mono`}
                      />
                    </div>

                    <div>
                      <label className={labelCls} htmlFor="ms-name">
                        显示名称（可选）
                      </label>
                      <input
                        id="ms-name"
                        value={fName}
                        onChange={(e) => setFName(e.target.value)}
                        placeholder="例如：我的 DeepSeek"
                        className={inputCls}
                      />
                    </div>

                    {/* 探测到的模型勾选列表 */}
                    {probed && (
                      <div>
                        <div className={labelCls}>
                          勾选要启用的模型（已识别 {probed.providerLabel}，共 {probed.models.length} 个）
                        </div>
                        {probed.models.length === 0 ? (
                          <div className="rounded border border-zinc-800 px-2 py-1.5 text-[11px] text-zinc-500">
                            接口未返回模型列表，请在下方手动填写模型名。
                          </div>
                        ) : (
                          <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-zinc-800 bg-zinc-950/50 p-1.5">
                            {probed.models.map((m) => (
                              <label
                                key={m}
                                className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-xs hover:bg-zinc-800/60"
                              >
                                <input
                                  type="checkbox"
                                  checked={checked.includes(m)}
                                  onChange={() => toggleChecked(m)}
                                  className="accent-indigo-500"
                                />
                                <span className="truncate font-mono text-zinc-200">{m}</span>
                                {m === probed.suggested && (
                                  <span className="ml-auto shrink-0 rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] text-indigo-300">
                                    推荐
                                  </span>
                                )}
                              </label>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    <div>
                      <label className={labelCls} htmlFor="ms-manual">
                        手动添加模型名（可选，多个用英文逗号分隔）
                      </label>
                      <input
                        id="ms-manual"
                        value={fManual}
                        onChange={(e) => setFManual(e.target.value)}
                        placeholder="如 deepseek-chat, deepseek-reasoner"
                        autoComplete="off"
                        spellCheck={false}
                        className={`${inputCls} font-mono`}
                      />
                    </div>

                    <label className="flex cursor-pointer items-start gap-2 text-xs text-zinc-400">
                      <input
                        type="checkbox"
                        checked={fPersist}
                        onChange={(e) => setFPersist(e.target.checked)}
                        className="mt-0.5 accent-indigo-500"
                      />
                      <span>记住在此浏览器（取消勾选 = 仅本次会话有效，关闭标签页即清除 Key；公共电脑建议取消）</span>
                    </label>

                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={saveNewProvider}
                        disabled={!fKey.trim()}
                        className="rounded-lg bg-indigo-500 px-4 py-2 text-xs font-medium text-white transition hover:bg-indigo-400 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        保存并启用
                      </button>
                    </div>
                  </div>
                </section>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
