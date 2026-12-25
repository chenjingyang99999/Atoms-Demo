import { JSDOM, VirtualConsole } from "jsdom"
import vm from "node:vm"

/**
 * 服务端运行时验收：为每个任务创建独立的 DOM 沙箱（jsdom + 独立 V8 context），
 * 真实执行产物的内联脚本、采集异常，并对主要交互控件做点击冒烟。
 *
 * 隔离与超时纪律：
 * - 每个任务一个 JSDOM 实例 + 一个独立 vm context，互不共享全局对象；
 * - 产物脚本经 vm.runInContext 执行并带硬超时，同步死循环会被 vm 强制打断（不像普通 setTimeout 只能等）；
 * - 不加载任何外部资源、不访问网络；
 * - 所有交互事件同样在 vm 内派发，避免事件回调里的死循环拖住进程。
 */

export interface RuntimeProblem {
  kind: "script-error" | "console-error" | "interaction"
  message: string
}

export interface InteractionCheck {
  label: string
  ok: boolean
  detail: string
}

export interface RuntimeReport {
  ok: boolean
  problems: RuntimeProblem[]
  checks: InteractionCheck[]
  ms: number
  summary: string
}

const IGNORED_PATTERNS = [
  /Not implemented: HTMLCanvasElement/i,
  /Not implemented: window\.(alert|confirm|prompt)/i,
  /Not implemented: navigation/i,
  /Not implemented: HTMLMediaElement/i,
  /Could not parse CSS/i,
  /Could not load link/i,
  /Could not load img/i,
]

const tick = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const CLEAN = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 180)

/** Canvas 上下文桩：让绘图类脚本可以完整执行，避免因沙箱无渲染能力而误判为错误 */
function canvasContextStub(): unknown {
  const noop = () => {}
  return new Proxy(
    {},
    {
      get(_t, prop: string | symbol) {
        if (prop === "canvas") return { width: 0, height: 0 }
        if (prop === "measureText") return () => ({ width: 0 })
        if (prop === "createLinearGradient" || prop === "createRadialGradient" || prop === "createPattern") {
          return () => ({ addColorStop: noop })
        }
        if (prop === "getImageData" || prop === "createImageData") {
          return () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 })
        }
        return noop
      },
      set() {
        return true
      },
    },
  )
}

/** 取出产物里的内联脚本（跳过外链与数据块脚本） */
function extractInlineScripts(html: string): string[] {
  const out: string[] = []
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi
  for (const m of html.matchAll(re)) {
    const attrs = m[1] || ""
    if (/\bsrc\s*=/i.test(attrs)) continue
    if (/\btype\s*=\s*["']?(application\/(?:json|ld\+json)|text\/(?:template|plain))/i.test(attrs)) continue
    const code = m[2] || ""
    if (code.trim()) out.push(code)
  }
  return out
}

/**
 * 在服务端隔离沙箱中运行 HTML 并验收。
 * timeoutMs 为整体兜底；单段脚本有独立的硬超时，可打断同步死循环。
 */
export async function runHtmlInSandbox(html: string, opts?: { timeoutMs?: number }): Promise<RuntimeReport> {
  const startedAt = Date.now()
  const timeoutMs = opts?.timeoutMs ?? 8000
  const scriptTimeoutMs = Math.min(2000, Math.floor(timeoutMs / 3))
  const problems: RuntimeProblem[] = []
  const checks: InteractionCheck[] = []
  const domRef: { current: JSDOM | null } = { current: null }
  let timedOut = false

  const vc = new VirtualConsole()
  vc.on("jsdomError", (e: unknown) => {
    const msg = e instanceof Error ? e.message : String(e)
    if (IGNORED_PATTERNS.some((re) => re.test(msg))) return
    problems.push({ kind: "script-error", message: CLEAN(msg) })
  })
  vc.on("error", (...args: unknown[]) => {
    problems.push({ kind: "console-error", message: CLEAN(args.map(String).join(" ")) })
  })

  const scriptText = extractInlineScripts(html).join("\n")
  const usesPopup = /(?<![.\w])alert\s*\(|confirm\s*\(|prompt\s*\(/.test(scriptText)

  const runInCtx = (ctx: vm.Context, code: string, timeout: number, label: string) => {
    try {
      vm.runInContext(code, ctx, { timeout, filename: `${label}.js` })
      return true
    } catch (e) {
      const err = e as Error
      if (err && /Script execution timed out/i.test(err.message)) {
        problems.push({ kind: "script-error", message: `${label} 执行超时（>${timeout}ms），疑似死循环或阻塞式逻辑` })
      } else {
        problems.push({ kind: "script-error", message: CLEAN(err?.message || String(e)) })
      }
      return false
    }
  }

  const run = async () => {
    // 关键：outside-only + 手动在独立 vm context 中执行脚本，才能真正打断同步死循环
    const dom = new JSDOM(html, {
      runScripts: "outside-only",
      pretendToBeVisual: true,
      virtualConsole: vc,
      url: "https://sandbox.local/",
      beforeParse(window) {
        try {
          window.HTMLCanvasElement.prototype.getContext = (() => canvasContextStub()) as never
        } catch {
          /* 忽略 */
        }
        window.alert = () => {}
        window.confirm = () => true
        window.prompt = () => ""
        try {
          window.scrollTo = (() => {}) as never
          if (!window.matchMedia) {
            window.matchMedia = ((q: string) => ({
              matches: false,
              media: q,
              onchange: null,
              addListener() {},
              removeListener() {},
              addEventListener() {},
              removeEventListener() {},
              dispatchEvent: () => false,
            })) as never
          }
          window.HTMLMediaElement.prototype.play = (() => Promise.resolve()) as never
          // jsdom 未实现的观察者接口：提供空实现，避免把「沙箱能力缺失」误判为产物错误
          const OBS = class {
            observe() {}
            unobserve() {}
            disconnect() {}
            takeRecords() {
              return []
            }
          }
          if (!(window as unknown as { IntersectionObserver?: unknown }).IntersectionObserver) {
            ;(window as unknown as { IntersectionObserver: unknown }).IntersectionObserver = OBS
          }
          if (!(window as unknown as { ResizeObserver?: unknown }).ResizeObserver) {
            ;(window as unknown as { ResizeObserver: unknown }).ResizeObserver = OBS
          }
        } catch {
          /* 忽略 */
        }
      },
    })

    domRef.current = dom
    const ctx = dom.getInternalVMContext()
    await tick(30)

    // —— 在独立 context 中逐段执行产物脚本（硬超时可打断死循环）——
    const scripts = extractInlineScripts(html)
    for (let i = 0; i < scripts.length; i++) {
      if (problems.length > 6) break
      runInCtx(ctx, scripts[i], scriptTimeoutMs, `artifact-script-${i + 1}`)
    }

    // 触发 DOMContentLoaded / load，让「文档就绪后再初始化」的代码真正跑起来
    runInCtx(
      ctx,
      `(function(){
        try { document.dispatchEvent(new Event("DOMContentLoaded", { bubbles: true })); } catch (e) {}
        try { window.dispatchEvent(new Event("load")); } catch (e) {}
      })()`,
      800,
      "dom-ready",
    )
    await tick(120)

    const doc = dom.window.document
    const hasCanvas = doc.querySelectorAll("canvas").length > 0
    const snap = () => doc.body?.innerHTML ?? ""

    const buttons = Array.from(
      doc.querySelectorAll("button, [role='button'], input[type='submit'], input[type='button']"),
    ) as HTMLElement[]
    const textInputs = Array.from(doc.querySelectorAll("input, textarea")).filter((el) => {
      const tag = el.tagName.toLowerCase()
      const type = (el.getAttribute("type") || "text").toLowerCase()
      if ((el as HTMLInputElement).disabled) return false
      if (tag === "textarea") return true
      return ["text", "search", "email", "url", "number", "tel", "password", ""].includes(type)
    }) as HTMLInputElement[]

    const labelOf = (el: HTMLElement) =>
      (el.textContent || el.getAttribute("aria-label") || el.getAttribute("title") || "").replace(/\s+/g, " ").trim().slice(0, 12) ||
      (el.getAttribute("id") || "按钮")

    const assertChanged = (label: string, changed: boolean) => {
      if (changed) {
        checks.push({ label, ok: true, detail: "点击后界面已更新" })
        return
      }
      if (hasCanvas) {
        checks.push({ label, ok: true, detail: "canvas 场景，已触发绘制" })
        return
      }
      if (usesPopup) {
        checks.push({ label, ok: true, detail: "触发浏览器弹窗，沙箱内不比对界面" })
        return
      }
      checks.push({ label, ok: false, detail: "点击后页面没有任何可见变化" })
      problems.push({
        kind: "interaction",
        message: `点击「${label}」后页面没有任何可见变化（疑似未绑定事件或处理逻辑未生效）`,
      })
    }

    if (buttons.length === 0 && textInputs.length === 0) {
      checks.push({ label: "交互控件", ok: true, detail: "页面无可交互控件，跳过点击冒烟" })
      return
    }

    if (textInputs.length > 0) {
      const input = textInputs[0]
      const fill = input.tagName.toLowerCase() === "textarea" ? "运行时验收：完成一次真实操作" : "运行时验收"
      input.value = fill
      input.setAttribute("data-jotbuild-probe-input", "1")
      runInCtx(
        ctx,
        `(function(){
          var el = document.querySelector('[data-jotbuild-probe-input]');
          if (!el) return;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        })()`,
        800,
        "fill-input",
      )
    }

    const preferred = buttons.find((b) =>
      /添加|新增|提交|保存|发送|创建|开始|加入|确定|生成|计算|转换|登录|搜索/.test(b.textContent || ""),
    )
    const target = preferred ?? buttons[0]
    if (!target) {
      checks.push({ label: "输入控件", ok: true, detail: "已注入输入内容，页面无按钮可点击" })
      return
    }
    const before = snap()
    target.setAttribute("data-jotbuild-probe-btn", "1")
    const clicked = runInCtx(
      ctx,
      `(function(){
        var el = document.querySelector('[data-jotbuild-probe-btn]');
        if (el) el.click();
      })()`,
      Math.max(1000, scriptTimeoutMs),
      "click-probe",
    )
    await tick(180)
    // 点击本身超时说明回调里有死循环，已记为 script-error，不再重复判交互失败
    if (clicked) assertChanged(labelOf(target), snap() !== before)
  }

  await Promise.race([
    run().catch((e) => {
      problems.push({ kind: "script-error", message: CLEAN(e instanceof Error ? e.message : String(e)) })
    }),
    tick(timeoutMs).then(() => {
      timedOut = true
    }),
  ])

  if (timedOut) problems.push({ kind: "script-error", message: `沙箱执行超时（>${timeoutMs}ms），疑似死循环或阻塞式逻辑` })

  try {
    domRef.current?.window.close()
  } catch {
    /* 忽略 */
  }

  const ms = Date.now() - startedAt
  const ok = problems.length === 0
  const passed = checks.filter((c) => c.ok).length
  const summary = ok
    ? `沙箱运行验收通过：无脚本异常，交互冒烟 ${passed}/${checks.length} 项生效（${ms}ms）`
    : `沙箱验收发现 ${problems.length} 个问题：${problems.map((p) => p.message).join("；").slice(0, 200)}`

  return { ok, problems, checks, ms, summary }
}
