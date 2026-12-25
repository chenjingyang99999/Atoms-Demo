"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import AgentTimeline from "./AgentTimeline"
import PreviewCanvas from "./PreviewCanvas"
import Toast, { type ToastData } from "./Toast"
import ModelSettings from "./ModelSettings"
import { api, getUid } from "@/lib/client"
import { providerLabel } from "@/lib/providers"
import {
  DEFAULT_MODEL_ID,
  activeLLMPayload,
  getSelectedModelId,
  loadModels,
  setSelectedModelId as persistSelectedModelId,
  type UserModelConfig,
} from "@/lib/model-config"
import type { AgentStep, ChatMessage, Project, Version } from "@/lib/types"

interface ServerDefaultInfo {
  available: boolean
  provider?: string
  providerLabel?: string
  model?: string
}

interface Props {
  projectId: string
  autoPrompt?: string
}

export default function Workspace({ projectId, autoPrompt }: Props) {
  const router = useRouter()
  const [project, setProject] = useState<Project | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [steps, setSteps] = useState<AgentStep[]>([])
  const [html, setHtml] = useState("")
  const [running, setRunning] = useState(false)
  const [input, setInput] = useState("")
  const [fixStatus, setFixStatus] = useState<"idle" | "fixing" | "failed">("idle")
  const [versions, setVersions] = useState<Version[]>([])
  const [showVersions, setShowVersions] = useState(false)
  const [toast, setToast] = useState<ToastData | null>(null)
  const [sharing, setSharing] = useState(false)
  const [rollingBackId, setRollingBackId] = useState<number | null>(null)
  // —— 模型选择：用户自配模型（浏览器本地）与站点默认模型并存 ——
  const [models, setModels] = useState<UserModelConfig[]>([])
  const [selectedId, setSelectedId] = useState<string>(DEFAULT_MODEL_ID)
  const [serverDefault, setServerDefault] = useState<ServerDefaultInfo | null>(null)
  const [showModelSettings, setShowModelSettings] = useState(false)
  const [modelMenuOpen, setModelMenuOpen] = useState(false)

  const notify = useCallback((text: string, kind: "info" | "success" | "error" = "info") => {
    setToast({ text, kind })
  }, [])

  const abortRef = useRef<AbortController | null>(null)
  // 用 ref 同步标记执行中，避免连续按 Enter 时状态未及时更新导致消息被丢弃
  const runningRef = useRef(false)
  const sharingRef = useRef(false)
  const rollingBackRef = useRef(false)
  const fixingRef = useRef(false)
  const fixCount = useRef(0)
  const autoStarted = useRef(false)
  const msgEndRef = useRef<HTMLDivElement>(null)

  const refreshVersions = useCallback(async () => {
    try {
      const r = await api<{ versions: Version[] }>(`/api/projects/${projectId}`)
      setVersions(r.versions)
    } catch {
      /* 忽略 */
    }
  }, [projectId])

  const load = useCallback(async () => {
    try {
      const r = await api<{ project: Project; messages: ChatMessage[]; versions: Version[] }>(
        `/api/projects/${projectId}`,
      )
      setProject(r.project)
      setMessages(r.messages)
      setHtml(r.project.html)
      setVersions(r.versions)
      // 每次重新加载项目都视为新的会话：重置自动修复轮次与状态
      fixCount.current = 0
      fixingRef.current = false
      setFixStatus("idle")
      // 恢复上次的 Agent 步骤时间线
      const lastAssistant = [...r.messages].reverse().find((m) => m.role === "assistant" && m.meta)
      if (lastAssistant?.meta) {
        try {
          const meta = JSON.parse(lastAssistant.meta) as { steps?: AgentStep[] }
          if (meta.steps) setSteps(meta.steps)
        } catch {
          /* 忽略坏数据 */
        }
      }
    } catch {
      notify("项目加载失败，可能已被删除", "error")
    }
  }, [projectId, notify])

  useEffect(() => {
    getUid()
    load()
  }, [load])

  // 读取浏览器本地的自定义模型列表与当前选择，并查询站点默认模型是否可用
  useEffect(() => {
    const list = loadModels()
    setModels(list)
    const saved = getSelectedModelId()
    const valid = saved !== DEFAULT_MODEL_ID && list.some((m) => m.id === saved) ? saved : DEFAULT_MODEL_ID
    setSelectedId(valid)
    if (valid !== saved) persistSelectedModelId(valid)
    fetch("/api/models")
      .then((r) => r.json())
      .then((d: { serverDefault?: ServerDefaultInfo }) => setServerDefault(d.serverDefault ?? { available: false }))
      .catch(() => setServerDefault({ available: false }))
  }, [])

  const handleModelsChanged = useCallback((next: UserModelConfig[], nextSelectedId: string) => {
    setModels(next)
    setSelectedId(nextSelectedId)
    persistSelectedModelId(nextSelectedId)
  }, [])

  const chooseModel = useCallback((id: string) => {
    setSelectedId(id)
    persistSelectedModelId(id)
    setModelMenuOpen(false)
  }, [])

  const activeUserModel = models.find((m) => m.id === selectedId)
  const activeModelLabel = activeUserModel
    ? activeUserModel.label
    : serverDefault?.available
      ? `默认 · ${serverDefault.providerLabel} / ${serverDefault.model}`
      : "未配置模型"
  const hasAnyModel = !!activeUserModel || !!serverDefault?.available

  useEffect(() => {
    msgEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" })
  }, [messages, steps])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 3500)
    return () => clearTimeout(t)
  }, [toast])

  const handleEvent = useCallback(
    (ev: Record<string, unknown>) => {
      if (ev.type === "step") {
        const step = ev.step as AgentStep
        setSteps((prev) => {
          const i = prev.findIndex((s) => s.key === step.key)
          if (i >= 0) {
            const copy = [...prev]
            copy[i] = step
            return copy
          }
          return [...prev, step]
        })
      } else if (ev.type === "result") {
        const r = ev as unknown as { html: string; title: string; steps: AgentStep[]; tokens: number; messageId: number }
        setHtml(r.html)
        setSteps(r.steps)
        setProject((p) => (p ? { ...p, title: r.title, html: r.html } : p))
        setMessages((prev) => [
          ...prev,
          {
            id: r.messageId,
            projectId,
            role: "assistant",
            content: `已生成「${r.title}」（${r.tokens} tokens）。可在右侧预览体验，继续输入指令即可增量改稿。`,
            meta: JSON.stringify({ steps: r.steps, tokens: r.tokens }),
            createdAt: Date.now(),
          },
        ])
        fixCount.current = 0
        setFixStatus("idle")
        refreshVersions()
      } else if (ev.type === "error") {
        setMessages((prev) => [
          ...prev,
          { id: -Date.now(), projectId, role: "error", content: String(ev.message ?? "生成失败"), meta: null, createdAt: Date.now() },
        ])
      }
    },
    [projectId, refreshVersions],
  )

  const generate = useCallback(
    async (prompt: string) => {
      if (!prompt.trim() || runningRef.current) return
      runningRef.current = true
      setRunning(true)
      setSteps([])
      setMessages((prev) => [
        ...prev,
        { id: -Date.now(), projectId, role: "user", content: prompt.trim(), meta: null, createdAt: Date.now() },
      ])
      const ac = new AbortController()
      abortRef.current = ac
      // 点「停止」时立即在本地收尾，不用等 fetch 抛错，避免界面继续显示生成中
      ac.signal.addEventListener("abort", () => {
        runningRef.current = false
        setRunning(false)
        setSteps((prev) =>
          prev.map((s) => (s.status === "running" ? { ...s, status: "skipped", detail: "已手动停止" } : s)),
        )
        setMessages((prev) => [
          ...prev,
          {
            id: -Date.now(),
            projectId,
            role: "assistant",
            content: "已停止生成，本次没有保存任何产物。可以调整提示词后重新发送。",
            meta: null,
            createdAt: Date.now(),
          },
        ])
        notify("已停止生成", "info")
        // 把本条指令放回输入框，方便微调后重新发送（不覆盖用户已经输入的新内容）
        setInput((cur) => (cur.trim() ? cur : prompt))
      })
      try {
        const res = await fetch("/api/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-uid": getUid() },
          // 使用站点默认模型时不带任何 Key；使用自配模型时才随 HTTPS 临时携带
          body: JSON.stringify({ projectId, prompt, llm: activeLLMPayload() }),
          signal: ac.signal,
        })
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: string }
          setMessages((prev) => [
            ...prev,
            {
              id: -Date.now(),
              projectId,
              role: "error",
              content: data.error || `请求失败（${res.status}）`,
              meta: null,
              createdAt: Date.now(),
            },
          ])
          return
        }
        const reader = res.body!.getReader()
        const decoder = new TextDecoder()
        let buf = ""
        for (;;) {
          if (ac.signal.aborted) break
          const { done, value } = await reader.read()
          if (done) break
          buf += decoder.decode(value, { stream: true })
          const lines = buf.split("\n")
          buf = lines.pop() ?? ""
          for (const line of lines) {
            if (!line.trim()) continue
            try {
              handleEvent(JSON.parse(line))
            } catch {
              /* 跳过坏行 */
            }
          }
        }
      } catch (e) {
        // 主动停止已在 abort 事件里收尾，这里不再重复提示
        if (!ac.signal.aborted) {
          setMessages((prev) => [
            ...prev,
            { id: -Date.now(), projectId, role: "error", content: `网络错误：${(e as Error).message}`, meta: null, createdAt: Date.now() },
          ])
        }
      } finally {
        runningRef.current = false
        setRunning(false)
        abortRef.current = null
      }
    },
    [projectId, handleEvent, notify],
  )

  // 首次带 prompt 进入：自动开始生成
  useEffect(() => {
    if (autoPrompt && !autoStarted.current && project && !project.html && messages.length === 0) {
      autoStarted.current = true
      generate(autoPrompt)
    }
  }, [autoPrompt, project, messages.length, generate])

  /** 自修复闭环（前端侧）：预览错误 → /api/fix（服务端修复 + 沙箱复验）→ 重渲染，最多 2 轮 */
  const onRuntimeError = useCallback(
    async (error: string) => {
      if (!html || running || fixingRef.current) return
      if (fixCount.current >= 2) {
        setFixStatus("failed")
        notify("已生成，但预览仍有报错；可手动改稿或在新窗口打开查看", "error")
        return
      }
      fixingRef.current = true
      fixCount.current += 1
      const round = fixCount.current
      const stepKey = `fix-${round}`
      const markStep = (status: "done" | "failed", detail: string) =>
        setSteps((prev) => prev.map((s) => (s.key === stepKey ? { ...s, status, detail } : s)))
      setFixStatus("fixing")
      setSteps((prev) => [
        ...prev,
        { key: stepKey, name: `自检修复（第 ${round} 轮）`, status: "running", detail: error.slice(0, 60) },
      ])
      let failed = false
      try {
        const r = await api<{ ok: boolean; html: string }>("/api/fix", {
          method: "POST",
          body: JSON.stringify({ projectId, error, llm: activeLLMPayload() }),
        })
        if (!r.ok) throw new Error("自动修复未通过服务端沙箱复验，已保留原版本")
        setHtml(r.html)
        setProject((p) => (p ? { ...p, html: r.html } : p))
        markStep("done", "已通过服务端沙箱复验并重渲染")
        setMessages((prev) => [
          ...prev,
          {
            id: -Date.now(),
            projectId,
            role: "assistant",
            content: "预览检测到运行时错误，已自动修复并通过服务端沙箱复验，重新渲染。",
            meta: null,
            createdAt: Date.now(),
          },
        ])
        refreshVersions()
        // 若新版本渲染后仍有报错，下一轮 onRuntimeError 会继续（最多 2 轮）；修复成功后计数器不重置，避免无限循环
      } catch (e) {
        failed = true
        const msg = e instanceof Error ? e.message : "请稍后重试"
        setFixStatus("failed")
        markStep("failed", msg.slice(0, 60))
        notify(`自动修复未生效：${msg.slice(0, 60)}`, "error")
      } finally {
        fixingRef.current = false
        // 成功则回到 idle；失败保持 failed 状态直到下次生成/重试
        if (!failed) setFixStatus("idle")
      }
    },
    [html, running, projectId, refreshVersions, notify],
  )

  async function share() {
    if (!project || sharingRef.current) return
    sharingRef.current = true
    setSharing(true)
    try {
      const r = await api<{ shareId: string }>(`/api/projects/${projectId}/share`, { method: "POST" })
      const url = `${window.location.origin}/share/${r.shareId}`
      let copied = false
      try {
        await navigator.clipboard.writeText(url)
        copied = true
      } catch {
        /* 浏览器拒绝写剪贴板时走降级提示 */
      }
      setProject((p) => (p ? { ...p, shareId: r.shareId } : p))
      if (copied) notify(`分享链接已复制：${url}`, "success")
      else notify(`分享链接已生成（请手动复制）：${url}`, "info")
    } catch (e) {
      notify(`分享失败：${e instanceof Error ? e.message : "请稍后重试"}`, "error")
    } finally {
      sharingRef.current = false
      setSharing(false)
    }
  }

  const lastUserPrompt = [...messages].reverse().find((m) => m.role === "user")?.content

  async function rollback(v: Version) {
    if (rollingBackRef.current) return
    rollingBackRef.current = true
    setRollingBackId(v.id)
    try {
      await api(`/api/projects/${projectId}`, { method: "PATCH", body: JSON.stringify({ html: v.html }) })
      setHtml(v.html)
      setShowVersions(false)
      refreshVersions()
      load()
      notify("已回滚到历史版本", "success")
    } catch (e) {
      notify(`回滚失败：${e instanceof Error ? e.message : "请稍后重试"}`, "error")
    } finally {
      rollingBackRef.current = false
      setRollingBackId(null)
    }
  }

  if (!project && !toast) {
    return <div className="flex h-screen items-center justify-center text-zinc-600">加载项目…</div>
  }

  return (
    <div className="flex h-screen overflow-hidden">
      {/* 左栏：对话 / 智能体面板 */}
      <aside className="flex w-[460px] shrink-0 flex-col border-r border-zinc-800 bg-zinc-950">
        <header className="flex items-center gap-2 border-b border-zinc-800 px-4 py-3">
          <Link href="/" className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200" title="返回首页">
            ←
          </Link>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold text-zinc-200">{project?.title ?? "加载中…"}</div>
            <div className="text-[10px] text-zinc-600">{versions.length} 个版本 · 匿名会话</div>
          </div>
          <button
            onClick={() => lastUserPrompt && generate(lastUserPrompt)}
            disabled={running || !lastUserPrompt}
            className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200 disabled:cursor-not-allowed disabled:opacity-40"
            title="用上一条指令重新生成"
          >
            {running && <span className="h-3 w-3 animate-spin rounded-full border-2 border-zinc-600 border-t-zinc-300" />}
            {running ? "生成中…" : "⟲ 重新生成"}
          </button>
          <button
            onClick={share}
            disabled={running || sharing || !html}
            className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200 disabled:cursor-not-allowed disabled:opacity-40"
            title="生成只读分享链接"
          >
            {sharing && <span className="h-3 w-3 animate-spin rounded-full border-2 border-zinc-600 border-t-zinc-300" />}
            {sharing ? "分享中…" : "⇪ 分享"}
          </button>
          <button
            onClick={() => setShowVersions(!showVersions)}
            disabled={!versions.length}
            className="rounded px-2 py-1 text-xs text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200 disabled:cursor-not-allowed disabled:opacity-40"
            title="版本历史"
          >
            ⏲ 版本
          </button>
        </header>

        {showVersions && (
          <div className="max-h-56 overflow-auto border-b border-zinc-800 bg-zinc-900/50 px-4 py-3 text-xs">
            <div className="mb-2 font-semibold text-zinc-400">版本历史（可回滚）</div>
            {versions.map((v) => (
              <div key={v.id} className="flex items-center gap-2 py-1 text-zinc-500">
                <span className="w-32 truncate">{v.label}</span>
                <span>{new Date(v.createdAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}</span>
                <span className="text-zinc-700">{(v.html.length / 1024).toFixed(1)}KB</span>
                <button
                  onClick={() => rollback(v)}
                  disabled={rollingBackId !== null}
                  className="ml-auto inline-flex items-center gap-1 rounded border border-zinc-700 px-2 py-0.5 text-zinc-400 transition hover:border-indigo-500 hover:text-indigo-300 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {rollingBackId === v.id && (
                    <span className="h-2.5 w-2.5 animate-spin rounded-full border border-indigo-400/40 border-t-indigo-400" />
                  )}
                  {rollingBackId === v.id ? "回滚中…" : "回滚"}
                </button>
              </div>
            ))}
          </div>
        )}

        {/* 消息流 + Agent 时间线 */}
        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
          {messages.map((m) => (
            <div key={m.id} className={m.role === "user" ? "flex justify-end" : ""}>
              <div
                className={
                  m.role === "user"
                    ? "max-w-[85%] rounded-lg bg-indigo-600 px-3 py-2 text-sm text-white"
                    : m.role === "error"
                      ? "max-w-full rounded-lg border border-red-900/60 bg-red-950/40 px-3 py-2 text-xs text-red-300"
                      : "max-w-[85%] rounded-lg bg-zinc-900 px-3 py-2 text-sm text-zinc-300"
                }
              >
                {m.content}
              </div>
            </div>
          ))}
          {running && (
            <div className="flex items-center gap-2 text-xs text-zinc-500">
              <span className="jotbuild-pulse h-1.5 w-1.5 rounded-full bg-indigo-400" />
              智能体执行中…
            </div>
          )}
          <AgentTimeline steps={steps} />
          <div ref={msgEndRef} />
        </div>

        {/* 输入区 */}
        <div className="border-t border-zinc-800 p-3">
          {/* 模型选择：站点默认 + 用户自配模型 */}
          <div className="mb-2 flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <button
                type="button"
                onClick={() => setModelMenuOpen((v) => !v)}
                disabled={running}
                className={`flex w-full items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs transition disabled:cursor-not-allowed disabled:opacity-50 ${
                  hasAnyModel
                    ? "border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-indigo-500"
                    : "border-amber-700/60 bg-amber-950/20 text-amber-300 hover:border-amber-500"
                }`}
                title="选择本次生成使用的模型"
              >
                <span className="shrink-0 text-zinc-500">模型</span>
                <span className="truncate font-medium">{activeModelLabel}</span>
                <span className="ml-auto shrink-0 text-zinc-500">▾</span>
              </button>
              {modelMenuOpen && (
                <>
                  <div className="fixed inset-0 z-10" onClick={() => setModelMenuOpen(false)} />
                  <div className="absolute bottom-full left-0 z-20 mb-1 max-h-72 w-full min-w-[280px] overflow-y-auto rounded-lg border border-zinc-700 bg-zinc-950 p-1 shadow-2xl">
                    <button
                      type="button"
                      onClick={() => chooseModel(DEFAULT_MODEL_ID)}
                      disabled={!serverDefault?.available}
                      className={`flex w-full flex-col rounded-md px-2 py-1.5 text-left text-xs transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50 ${
                        selectedId === DEFAULT_MODEL_ID && serverDefault?.available ? "bg-indigo-950/40" : ""
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-zinc-200">
                          站点默认
                          {serverDefault?.available ? ` · ${serverDefault.providerLabel} / ${serverDefault.model}` : ""}
                        </span>
                        {selectedId === DEFAULT_MODEL_ID && serverDefault?.available && (
                          <span className="shrink-0 text-[10px] text-indigo-400">✓ 当前</span>
                        )}
                      </div>
                      <div className="text-[10px] text-zinc-500">
                        {serverDefault?.available ? "站长提供，无需配置 Key" : "站点未配置默认模型"}
                      </div>
                    </button>
                    {models.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => chooseModel(m.id)}
                        className={`flex w-full flex-col rounded-md px-2 py-1.5 text-left text-xs transition hover:bg-zinc-800 ${
                          selectedId === m.id ? "bg-indigo-950/40" : ""
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-zinc-200">{m.label}</span>
                          {selectedId === m.id && <span className="shrink-0 text-[10px] text-indigo-400">✓ 当前</span>}
                        </div>
                        <div className="truncate text-[10px] text-zinc-500">
                          {providerLabel(m.provider)} · {m.model}
                          {!m.persisted ? " · 仅本次会话" : ""}
                        </div>
                      </button>
                    ))}
                    <div className="my-1 border-t border-zinc-800" />
                    <button
                      type="button"
                      onClick={() => {
                        setModelMenuOpen(false)
                        setShowModelSettings(true)
                      }}
                      className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs text-indigo-300 transition hover:bg-zinc-800"
                    >
                      ⚙ 管理模型 / 添加模型…
                    </button>
                  </div>
                </>
              )}
            </div>
            <button
              type="button"
              onClick={() => setShowModelSettings(true)}
              disabled={running}
              className="shrink-0 rounded-lg border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-400 transition hover:border-indigo-500 hover:text-indigo-300 disabled:cursor-not-allowed disabled:opacity-50"
              title="模型设置：自定义你的大模型"
            >
              ⚙ 模型设置
            </button>
          </div>
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault()
                if (runningRef.current) {
                  // 执行中不静默丢弃：保留输入内容并提示，等当前任务完成后再发送
                  notify("智能体正在执行中，请等待当前任务完成后再发送", "info")
                  return
                }
                const p = input.trim()
                if (!p) return
                generate(p)
                setInput("")
              }
            }}
            rows={2}
            placeholder={html ? "继续改稿，如：把主色改成深蓝…" : "描述你想做的应用…"}
            className="w-full resize-none rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm outline-none transition placeholder:text-zinc-600 focus:border-indigo-500"
          />
          <div className="mt-2 flex items-center justify-between">
            <span className="text-[10px] text-zinc-600">Enter 发送 · Shift+Enter 换行</span>
            {running ? (
              <button
                onClick={() => abortRef.current?.abort()}
                className="rounded-md border border-zinc-700 px-3 py-1.5 text-xs text-zinc-300 transition hover:border-red-500 hover:text-red-300 active:scale-[0.98]"
              >
                停止
              </button>
            ) : (
              <button
                onClick={() => {
                  if (runningRef.current) return
                  const p = input.trim()
                  if (!p) return
                  generate(p)
                  setInput("")
                }}
                disabled={!input.trim()}
                className="rounded-md bg-indigo-500 px-4 py-1.5 text-xs font-medium text-white transition hover:bg-indigo-400 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
              >
                发送
              </button>
            )}
          </div>
        </div>
      </aside>

      {/* 右栏：沙箱预览画布 */}
      <main className="relative flex-1">
        <PreviewCanvas html={html} projectId={projectId} onRuntimeError={onRuntimeError} fixStatus={fixStatus} />
      </main>

      <Toast toast={toast} />
      <ModelSettings
        open={showModelSettings}
        onClose={() => setShowModelSettings(false)}
        models={models}
        selectedId={selectedId}
        serverDefault={serverDefault}
        onChanged={handleModelsChanged}
      />
    </div>
  )
}
