"use client"

export type ToastKind = "info" | "success" | "error"

export interface ToastData {
  text: string
  kind?: ToastKind
}

const STYLE: Record<ToastKind, { box: string; icon: string; symbol: string }> = {
  info: {
    box: "border-zinc-700/80 bg-zinc-900/95 text-zinc-200",
    icon: "text-indigo-400",
    symbol: "●",
  },
  success: {
    box: "border-emerald-700/60 bg-emerald-950/90 text-emerald-100",
    icon: "text-emerald-400",
    symbol: "✓",
  },
  error: {
    box: "border-red-800/70 bg-red-950/90 text-red-100",
    icon: "text-red-400",
    symbol: "✕",
  },
}

/** 统一的轻量提示条（顶部居中，自动淡出由父组件控制） */
export default function Toast({ toast }: { toast: ToastData | null }) {
  if (!toast) return null
  const kind = toast.kind ?? "info"
  const s = STYLE[kind]
  return (
    <div
      role="status"
      aria-live="polite"
      className={`toast-in pointer-events-none fixed left-1/2 top-4 z-[70] flex max-w-[min(92vw,34rem)] -translate-x-1/2 items-start gap-2 rounded-xl border px-4 py-2.5 text-xs leading-relaxed shadow-2xl backdrop-blur ${s.box}`}
    >
      <span className={`mt-px shrink-0 ${s.icon}`}>{s.symbol}</span>
      <span className="break-all">{toast.text}</span>
    </div>
  )
}
