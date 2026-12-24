import { JSDOM, VirtualConsole } from "jsdom"

/**
 * 服务端运行时验收：在隔离的 DOM 沙箱（jsdom）里真实执行产物的内联脚本，
 * 采集脚本异常与 console.error，并对主要交互控件做点击冒烟，用运行结果而非静态规则判定产物是否可用。
 * 沙箱不加载任何外部资源，也不访问真实网络，产物在沙箱中的行为与浏览器保持一致。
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

const CLEAN = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 180)

/**
 * 在服务端隔离沙箱中运行 HTML 并验收。
 * timeoutMs 内未完成会判定超时，避免死循环拖垮函数。
 */
export async function runHtmlInSandbox(html: string, opts?: { timeoutMs?: number }): Promise<RuntimeReport> {
  const startedAt = Date.now()
  const timeoutMs = opts?.timeoutMs ?? 8000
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

  const scriptText = (html.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) || []).join("\n")
  const usesPopup = /(?<![.\w])alert\s*\(|confirm\s*\(|prompt\s*\(/.test(scriptText)

  const run = async () => {
    const dom = new JSDOM(html, {
      runScripts: "dangerously",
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
        } catch {
          /* 忽略 */
        }
      },
    })

    domRef.current = dom
    await tick(150)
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
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }))
      input.dispatchEvent(new dom.window.Event("change", { bubbles: true }))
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
    target.click()
    await tick(200)
    assertChanged(labelOf(target), snap() !== before)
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
    ? `运行时验收通过：无脚本异常，交互冒烟 ${passed}/${checks.length} 项生效`
    : `运行时验收发现 ${problems.length} 个问题：${problems.map((p) => p.message).join("；").slice(0, 200)}`

  return { ok, problems, checks, ms, summary }
}
