"use client"

import { useEffect, useRef, useState } from "react"
import { PROVIDERS, findProvider, providerLabel } from "@/lib/providers"
import {
  DEFAULT_MODEL_ID,
  clearModels,
  defaultModelLabel,
  loadModels,
  maskKey,
  removeModel,
  upsertModel,
  type UserModelConfig,
} from "@/lib/model-config"

interface ServerDefaultInfo {
  available: boolean
  provider?: string
  providerLabel?: string
  model?: string
}

interface Props {
  open: boolean
  onClose: () => void
  models: UserModelConfig[]
  selectedId: string
  serverDefault: ServerDefaultInfo | null
  /** 配置变化后通知父组件刷新列表与当前选择 */
  onChanged: (models: UserModelConfig[], selectedId: string) => void
}

type ProbeResponse =
  | { ok: true; provider: string; providerLabel: string; baseURL: string; models: string[]; suggested: string }
  | { ok: false; message: string }

export default function ModelSettings({ open, onClose, models, selectedId, serverDefault, onChanged }: Props) {
  const [provider, setProvider] = useState("auto")
  const [apiKey, setApiKey] = useState("")
  const [baseURL, setBaseURL] = useState("")
  const [model, setModel] = useState("")
  const [label, setLabel] = useState("")
  const [persist, setPersist] = useState(true)
  const [showKey, setShowKey] = useState(false)
  const [probing, setProbing] = useState(false)
  const [probeModels, setProbeModels] = useState<string[]>([])
  const [msg, setMsg] = useState<{ kind: "ok" | "err" | "info"; text: string } | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)
  const probingRef = useRef(false)

  // 每次打开弹窗时重置表单状态与提示
  useEffect(() => {
    if (!open) return
    setMsg(null)
    setConfirmClear(false)
  }, [open])

  useEffect(() => {
    if (!msg) return
    const t = setTimeout(() => setMsg(null), 5000)
    return () => clearTimeout(t)
  }, [msg])

  if (!open) return null

  const activePreset = findProvider(provider)

  function chooseModel(id: string) {
    onChanged(loadModels(), id)
  }

  async function runProbe() {
    if (probingRef.current) return
    if (!apiKey.trim()) {
      setMsg({ kind: "err", text: "请先填写 API Key 再进行识别" })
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
          apiKey: apiKey.trim(),
          provider: provider === "auto" ? undefined : provider,
          baseURL: baseURL.trim() || undefined,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as ProbeResponse
      if (!res.ok || !data.ok) {
        setProbeModels([])
        setMsg({ kind: "err", text: ("message" in data && data.message) || "识别失败，请检查 Key 或手动选择厂商" })
        return
      }
      setProvider(data.provider)
      if (data.provider === "compatible") setBaseURL(data.baseURL)
      setProbeModels(data.models)
      if (data.suggested) setModel(data.suggested)
      if (!label.trim() && data.suggested) setLabel(defaultModelLabel(data.provider, data.suggested))
      setMsg({
        kind: "ok",
        text: `已识别：${data.providerLabel}${data.suggested ? ` · 推荐模型 ${data.suggested}` : ""}${data.models.length > 1 ? `（共 ${data.models.length} 个可用模型，可在模型名下拉里改选）` : ""}`,
      })
    } catch (e) {
      setMsg({ kind: "err", text: `识别请求失败：${e instanceof Error ? e.message : "请稍后重试"}` })
    } finally {
      probingRef.current = false
      setProbing(false)
    }
  }

  function saveModel() {
    if (!apiKey.trim()) {
      setMsg({ kind: "err", text: "请填写 API Key" })
      return
    }
    if (!model.trim()) {
      setMsg({ kind: "err", text: "请填写模型名（可点击「自动识别」自动获取）" })
      return
    }
    const cfg = upsertModel(
      {
        label: label.trim() || defaultModelLabel(provider, model.trim()),
        provider,
        baseURL: baseURL.trim() || undefined,
        model: model.trim(),
        apiKey: apiKey.trim(),
      },
      persist,
    )
    onChanged(loadModels(), cfg.id)
    // 清空 Key 输入框，避免明文停留在界面上
    setApiKey("")
    setShowKey(false)
    setModel("")
    setLabel("")
    setProbeModels([])
    setMsg({
      kind: "ok",
      text: `已保存并使用「${cfg.label}」。${persist ? "Key 已保存在本浏览器。" : "Key 仅在本次会话有效，关闭标签页即清除。"}`,
    })
  }

  function deleteModel(m: UserModelConfig) {
    removeModel(m.id)
    const next = loadModels()
    const nextSelected = selectedId === m.id ? DEFAULT_MODEL_ID : selectedId
    onChanged(next, nextSelected)
    setMsg({ kind: "info", text: `已删除「${m.label}」` })
  }

  function doClear() {
    if (!confirmClear) {
      setConfirmClear(true)
      return
    }
    clearModels()
    onChanged([], DEFAULT_MODEL_ID)
    setConfirmClear(false)
    setMsg({ kind: "info", text: "已清除本浏览器保存的全部自定义模型与 Key" })
  }

  const inputCls =
    "w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-200 outline-none transition placeholder:text-zinc-600 focus:border-indigo-500 disabled:opacity-50"
  const labelCls = "mb-1 block text-[11px] font-medium text-zinc-400"

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={onClose}>
      <div
        className="flex max-h-[88vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-zinc-700 bg-zinc-950 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3">
          <div>
            <div className="text-sm font-semibold text-zinc-100">模型设置</div>
            <div className="text-[11px] text-zinc-500">自定义你的大模型，在对话框下方随时切换</div>
          </div>
          <button
            onClick={onClose}
            className="rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
            title="关闭"
          >
            ✕
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {/* 安全说明 */}
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2.5 text-[11px] leading-relaxed text-zinc-400">
            <span className="font-medium text-zinc-300">Key 安全说明：</span>
            API Key 只保存在你当前浏览器（localStorage / sessionStorage），
            <span className="text-zinc-300">不会写入 Jotbuild 数据库、不写日志、不回显</span>
            ；仅在你使用该模型生成 / 改稿时，随 HTTPS 请求临时传给服务端调用模型，请求结束即释放。
            生成产物运行在隔离沙箱中，读不到这里的 Key。公共电脑建议勾选「仅本次会话」或使用后删除。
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

          {/* 站点默认模型 */}
          <section>
            <div className="mb-2 text-xs font-semibold text-zinc-400">站点提供的默认模型</div>
            {serverDefault?.available ? (
              <div
                className={`flex items-center gap-2 rounded-lg border px-3 py-2.5 ${
                  selectedId === DEFAULT_MODEL_ID ? "border-indigo-500/70 bg-indigo-950/20" : "border-zinc-800 bg-zinc-900/40"
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm text-zinc-200">
                    站点默认 · {serverDefault.providerLabel} / {serverDefault.model}
                  </div>
                  <div className="text-[11px] text-zinc-500">由站长提供，直接可用，无需配置 Key</div>
                </div>
                {selectedId === DEFAULT_MODEL_ID ? (
                  <span className="rounded bg-indigo-500/20 px-2 py-0.5 text-[11px] text-indigo-300">使用中</span>
                ) : (
                  <button
                    onClick={() => chooseModel(DEFAULT_MODEL_ID)}
                    className="rounded border border-zinc-700 px-2 py-1 text-xs text-zinc-300 transition hover:border-indigo-500 hover:text-indigo-300"
                  >
                    使用
                  </button>
                )}
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-zinc-800 px-3 py-2.5 text-xs text-zinc-500">
                站点未配置默认模型 —— 请添加你自己的模型继续使用。
              </div>
            )}
          </section>

          {/* 我的模型 */}
          <section>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-400">
                我的模型（{models.length}）
              </span>
              {models.length > 0 && (
                <button
                  onClick={doClear}
                  onMouseLeave={() => setConfirmClear(false)}
                  className="text-[11px] text-zinc-500 transition hover:text-red-400"
                >
                  {confirmClear ? "再点一次确认清除全部" : "清除全部"}
                </button>
              )}
            </div>
            {models.length === 0 ? (
              <div className="rounded-lg border border-dashed border-zinc-800 px-3 py-3 text-xs text-zinc-600">
                还没有自定义模型。在下方添加你的第一个模型（支持 DeepSeek / OpenAI / Claude / Gemini / 通义 / Kimi / 自定义中转等）。
              </div>
            ) : (
              <div className="space-y-2">
                {models.map((m) => {
                  const active = selectedId === m.id
                  return (
                    <div
                      key={m.id}
                      className={`flex items-center gap-2 rounded-lg border px-3 py-2.5 ${
                        active ? "border-indigo-500/70 bg-indigo-950/20" : "border-zinc-800 bg-zinc-900/40"
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-sm text-zinc-200">{m.label}</span>
                          {!m.persisted && (
                            <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-400">
                              仅本次会话
                            </span>
                          )}
                        </div>
                        <div className="truncate text-[11px] text-zinc-500">
                          {providerLabel(m.provider)} · {m.model} · Key {maskKey(m.apiKey)}
                        </div>
                      </div>
                      {active ? (
                        <span className="rounded bg-indigo-500/20 px-2 py-0.5 text-[11px] text-indigo-300">使用中</span>
                      ) : (
                        <button
                          onClick={() => chooseModel(m.id)}
                          className="rounded border border-zinc-700 px-2 py-1 text-xs text-zinc-300 transition hover:border-indigo-500 hover:text-indigo-300"
                        >
                          使用
                        </button>
                      )}
                      <button
                        onClick={() => deleteModel(m)}
                        className="rounded px-2 py-1 text-xs text-zinc-500 transition hover:bg-red-950/40 hover:text-red-400"
                        title="删除该模型及其本地 Key"
                      >
                        删除
                      </button>
                    </div>
                  )
                })}
              </div>
            )}
          </section>

          {/* 添加模型 */}
          <section className="rounded-lg border border-zinc-800 bg-zinc-900/30 p-4">
            <div className="mb-3 text-xs font-semibold text-zinc-400">添加模型</div>
            <div className="space-y-3">
              <div>
                <label className={labelCls} htmlFor="ms-provider">
                  厂商
                </label>
                <select
                  id="ms-provider"
                  value={provider}
                  onChange={(e) => {
                    setProvider(e.target.value)
                    setProbeModels([])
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
                      type={showKey ? "text" : "password"}
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder={activePreset?.keyPlaceholder || "粘贴你的 API Key"}
                      autoComplete="off"
                      spellCheck={false}
                      className={`${inputCls} pr-14 font-mono`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowKey((v) => !v)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded px-1.5 py-0.5 text-[11px] text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-300"
                    >
                      {showKey ? "隐藏" : "显示"}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={runProbe}
                    disabled={probing || !apiKey.trim()}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-zinc-700 px-3 py-2 text-xs text-zinc-300 transition hover:border-indigo-500 hover:text-indigo-300 disabled:cursor-not-allowed disabled:opacity-40"
                    title="用当前 Key 自动识别厂商与可用模型"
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
                  value={baseURL}
                  onChange={(e) => setBaseURL(e.target.value)}
                  placeholder={activePreset?.baseURL || "https://your-api.example.com/v1（本地 Ollama 支持 http://localhost）"}
                  autoComplete="off"
                  spellCheck={false}
                  className={`${inputCls} font-mono`}
                />
              </div>

              <div>
                <label className={labelCls} htmlFor="ms-model">
                  模型名
                </label>
                <input
                  id="ms-model"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  list="ms-model-options"
                  placeholder={probeModels.length ? "从下拉中选择，或直接输入" : "如 deepseek-chat / gpt-4o-mini / qwen-plus"}
                  autoComplete="off"
                  spellCheck={false}
                  className={`${inputCls} font-mono`}
                />
                <datalist id="ms-model-options">
                  {probeModels.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </div>

              <div>
                <label className={labelCls} htmlFor="ms-label">
                  显示名称（可选）
                </label>
                <input
                  id="ms-label"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder={model.trim() ? defaultModelLabel(provider, model.trim()) : "对话框下拉里显示的名字"}
                  className={inputCls}
                />
              </div>

              <label className="flex cursor-pointer items-start gap-2 text-xs text-zinc-400">
                <input
                  type="checkbox"
                  checked={persist}
                  onChange={(e) => setPersist(e.target.checked)}
                  className="mt-0.5 accent-indigo-500"
                />
                <span>
                  记住在此浏览器（取消勾选 = 仅本次会话有效，关闭标签页即清除 Key；公共电脑建议取消）
                </span>
              </label>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={saveModel}
                  disabled={!apiKey.trim() || !model.trim()}
                  className="rounded-lg bg-indigo-500 px-4 py-2 text-xs font-medium text-white transition hover:bg-indigo-400 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  保存并使用
                </button>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}
