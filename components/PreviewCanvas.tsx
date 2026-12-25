"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { injectMonitor } from "@/lib/html"

interface Props {
  html: string
  /** 当前项目 ID：用于把产物里的 localStorage 持久化到父页面（刷新后仍在） */
  projectId?: string
  /** 预览运行时捕获到错误（已去抖合并）时触发，由父组件决定是否走自修复 */
  onRuntimeError?: (error: string) => void
  fixStatus?: "idle" | "fixing" | "failed"
}

/** 产物数据在父页面的持久化 key（按项目隔离） */
const artifactKey = (projectId: string) => `jotbuild-artifact:${projectId}`

function readArtifactStorage(projectId?: string): Record<string, string> {
  if (!projectId || typeof window === "undefined") return {}
  try {
    const raw = window.localStorage.getItem(artifactKey(projectId))
    return raw ? (JSON.parse(raw) as Record<string, string>) : {}
  } catch {
    return {}
  }
}

function writeArtifactStorage(projectId: string, data: Record<string, string>) {
  try {
    window.localStorage.setItem(artifactKey(projectId), JSON.stringify(data))
  } catch {
    /* 容量或隐私模式受限时忽略 */
  }
}

/** 右栏沙箱预览画布：sandbox iframe(srcdoc) + 运行时错误监控 + 代码/预览切换 */
export default function PreviewCanvas({ html, projectId, onRuntimeError, fixStatus }: Props) {
  const [view, setView] = useState<"preview" | "code">("preview")
  const [refreshKey, setRefreshKey] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const [seed, setSeed] = useState<Record<string, string>>(() => readArtifactStorage(projectId))
  const refreshingRef = useRef(false)
  const openWinAt = useRef(0)
  const errorBuf = useRef<string[]>([])
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const projectRef = useRef(projectId)
  // 用 ref 持有最新回调：避免 onRuntimeError 变化导致监听器反复重建、把待聚合的错误计时器清掉
  const onErrorRef = useRef(onRuntimeError)
  useEffect(() => {
    onErrorRef.current = onRuntimeError
  }, [onRuntimeError])

  useEffect(() => {
    projectRef.current = projectId
    setSeed(readArtifactStorage(projectId))
  }, [projectId])

  const sandboxed = useMemo(() => injectMonitor(html, { seed, bridge: !!projectId }), [html, seed, projectId])

  useEffect(() => {
    function onMessage(e: MessageEvent) {
      // 只接受当前预览 iframe 发来的错误，忽略「新窗口打开」等其他来源
      if (iframeRef.current && e.source !== iframeRef.current.contentWindow) return
      const d = e.data as { __jotbuildPreview?: string; message?: string; area?: string; action?: string; key?: string; value?: string }
      if (!d) return
      // 产物 localStorage 写入 → 持久化到父页面，刷新后回填
      if (d.__jotbuildPreview === "storage" && d.area === "local" && projectRef.current) {
        const pid = projectRef.current
        const data = readArtifactStorage(pid)
        if (d.action === "set" && d.key) data[d.key] = String(d.value ?? "")
        else if (d.action === "remove" && d.key) delete data[d.key]
        else if (d.action === "clear") for (const k of Object.keys(data)) delete data[k]
        writeArtifactStorage(pid, data)
        return
      }
      if (d.__jotbuildPreview !== "error" || !d.message) return
      errorBuf.current.push(d.message)
      if (timer.current) clearTimeout(timer.current)
      // 收到错误后等 2s 聚合，避免连环报错触发多次修复
      timer.current = setTimeout(() => {
        const merged = [...new Set(errorBuf.current)].slice(0, 3).join("\n")
        errorBuf.current = []
        if (merged) onErrorRef.current?.(merged)
      }, 2000)
    }
    window.addEventListener("message", onMessage)
    return () => {
      window.removeEventListener("message", onMessage)
      if (timer.current) clearTimeout(timer.current)
    }
  }, [])

  // html 变化即视为一次全新渲染：清掉旧版本尚未触发的报错聚合，避免用旧错误去修新版本
  useEffect(() => {
    if (timer.current) {
      clearTimeout(timer.current)
      timer.current = null
    }
    errorBuf.current = []
    setRefreshKey((k) => k + 1)
  }, [html])

  function refreshPreview() {
    if (refreshingRef.current) return
    refreshingRef.current = true
    // 重新从父页面读取一次产物数据快照，确保刷新后看到的是最新持久化内容
    setSeed(readArtifactStorage(projectRef.current))
    setRefreshKey((k) => k + 1)
    setRefreshing(true)
    setTimeout(() => {
      refreshingRef.current = false
      setRefreshing(false)
    }, 700)
  }

  function openInNewWindow() {
    // 1.2 秒内的重复点击直接忽略，避免一次点击弹出多个窗口
    const now = Date.now()
    if (now - openWinAt.current < 1200) return
    openWinAt.current = now
    const blob = new Blob([html], { type: "text/html" })
    window.open(URL.createObjectURL(blob), "_blank", "noopener")
  }

  return (
    <div className="flex h-full flex-col bg-zinc-950">
      <div className="flex items-center gap-2 border-b border-zinc-800 px-3 py-2">
        <div className="flex rounded-md border border-zinc-700 p-0.5 text-xs">
          <button
            onClick={() => setView("preview")}
            className={`rounded px-2 py-1 transition ${view === "preview" ? "bg-zinc-700 text-zinc-100" : "text-zinc-500 hover:text-zinc-300"}`}
          >
            预览
          </button>
          <button
            onClick={() => setView("code")}
            className={`rounded px-2 py-1 transition ${view === "code" ? "bg-zinc-700 text-zinc-100" : "text-zinc-500 hover:text-zinc-300"}`}
          >
            代码
          </button>
        </div>
        <span className="text-xs text-zinc-600">
          {fixStatus === "fixing" && <span className="jotbuild-pulse text-amber-400">⟳ 自动修复中…</span>}
          {fixStatus === "failed" && <span className="text-red-400">修复未完全成功，可手动调整</span>}
        </span>
        <div className="ml-auto flex items-center gap-1 text-xs text-zinc-400">
          <button
            onClick={refreshPreview}
            disabled={refreshing}
            className="inline-flex items-center gap-1 rounded px-2 py-1 transition hover:bg-zinc-800 hover:text-zinc-200 disabled:cursor-not-allowed disabled:opacity-50"
            title="重新渲染预览"
          >
            <span className={refreshing ? "inline-block animate-spin" : ""}>⟳</span>
            {refreshing ? "刷新中…" : "刷新"}
          </button>
          <button
            onClick={openInNewWindow}
            className="rounded px-2 py-1 transition hover:bg-zinc-800 hover:text-zinc-200"
            title="渲染异常时的旁路演示"
          >
            ↗ 新窗口打开
          </button>
          <span className="ml-2 text-zinc-700">sandbox</span>
        </div>
      </div>

      <div className="relative min-h-0 flex-1">
        {view === "preview" ? (
          html ? (
            <iframe
              ref={iframeRef}
              key={refreshKey}
              srcDoc={sandboxed}
              title="生成产物预览"
              className="preview-in h-full w-full bg-white"
              sandbox="allow-scripts allow-forms allow-modals allow-popups"
            />
          ) : (
            <div className="flex h-full items-center justify-center text-sm text-zinc-600">
              生成完成后，可运行的应用会在这里出现
            </div>
          )
        ) : (
          <pre className="absolute inset-0 overflow-auto p-4 text-xs leading-relaxed text-zinc-400">
            <code>{html || "（尚无产物）"}</code>
          </pre>
        )}
      </div>
    </div>
  )
}
