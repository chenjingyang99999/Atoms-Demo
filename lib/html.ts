/** 清洗模型输出：去掉 markdown 围栏与前后杂讯，拿到纯 HTML 字符串 */
export function cleanHtml(raw: string): string {
  let s = (raw ?? "").trim();
  // 去掉 ```html ... ``` 围栏
  s = s.replace(/^```(?:html|htm)?\s*\n?/i, "").replace(/\n?```\s*$/i, "");
  // 兜底：围栏出现在中间时，截取围栏内的内容
  const fence = s.match(/```(?:html|htm)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1];
  s = s.trim();
  // 如果有多余的前置说明文字，从 <!DOCTYPE 或 <html 截起
  const idx = s.search(/<!DOCTYPE html|<html[\s>]/i);
  if (idx > 0) s = s.slice(idx);
  return s;
}

export function looksLikeHtml(s: string): boolean {
  return /<!DOCTYPE html|<html[\s>]/i.test(s) && /<\/html>/i.test(s);
}

/** 归一化比较两版 HTML 是否实质相同（忽略空白差异） */
export function htmlChanged(before: string, after: string): boolean {
  const norm = (s: string) => (s || "").replace(/\s+/g, " ").trim();
  return norm(before) !== norm(after);
}

/** 稳定的内容指纹（djb2 + 长度），用于判断「同一版本」的场景去重 */
export function hashHtml(html: string): string {
  const s = html || "";
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + ":" + s.length.toString(36);
}

export interface HtmlAudit {
  ok: boolean;
  issues: string[];
  buttons: number;
  wiredButtons: number;
}

/**
 * 产物静态检查：在落库前拦住最影响「可运行 / 可交互」的两类问题：
 * 1) 引用外部资源（CDN 脚本、字体、图片等）——沙箱预览与国内网络下会加载失败，导致样式或交互失效；
 * 2) 存在按钮 / 空链接但没有任何事件绑定——点击无响应。
 */
export function auditHtml(html: string): HtmlAudit {
  const issues: string[] = [];
  if (!looksLikeHtml(html)) issues.push("缺少完整的 HTML 文档结构（需以 <!DOCTYPE html> 开头并以 </html> 结尾）");

  const scriptOpens = (html.match(/<script\b[^>]*>/gi) || []).length;
  const scriptCloses = (html.match(/<\/script>/gi) || []).length;
  if (scriptOpens !== scriptCloses) {
    issues.push(`<script> 标签未成对闭合（开启 ${scriptOpens} 个 / 闭合 ${scriptCloses} 个）`);
  }

  // —— 1) 外链资源检查 ——
  const external = new Set<string>();
  const extRules: Array<[RegExp, string]> = [
    [/<script\b[^>]*\bsrc\s*=\s*["']?(https?:\/\/[^"'\s>]+)/gi, "脚本"],
    [/<link\b[^>]*\bhref\s*=\s*["']?(https?:\/\/[^"'\s>]+)/gi, "样式/图标"],
    [/<img\b[^>]*\bsrc\s*=\s*["']?(https?:\/\/[^"'\s>]+)/gi, "图片"],
    [/<iframe\b[^>]*\bsrc\s*=\s*["']?(https?:\/\/[^"'\s>]+)/gi, "内嵌页面"],
    [/@import\s+(?:url\()?\s*["']?(https?:\/\/[^"'\s)]+)/gi, "CSS 导入"],
    [/url\(\s*["']?(https?:\/\/[^"'\s)]+)/gi, "CSS 资源"],
  ];
  for (const [re, kind] of extRules) {
    for (const m of html.matchAll(re)) external.add(`${kind} ${m[1].slice(0, 60)}`);
  }
  if (external.size) {
    issues.push(`引用了外部资源（禁止，必须全部内联自包含）：${[...external].slice(0, 3).join("；")}`);
  }

  // —— 2) 静态交互控件绑定检查 ——
  const scriptText = (html.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) || []).join("\n");
  const staticHtml = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");

  const anyBinding =
    /addEventListener\s*\(/.test(scriptText) ||
    /\.on[a-z]+\s*=/.test(scriptText) ||
    /\bon(?:click|input|change|submit|keydown|keyup|keypress|mousedown|mouseup|touchstart|touchend|pointerdown)\s*=/i.test(scriptText);
  const tagDelegation =
    /(?:querySelectorAll|getElementsByTagName)\s*\(\s*["'`](?:button|\.btn|\[role)/i.test(scriptText) ||
    /closest\s*\(\s*["'`]button/i.test(scriptText);
  const anchorDelegation =
    /(?:querySelectorAll|getElementsByTagName)\s*\(\s*["'`]a(?:["'`\]\s,.]|\[)/i.test(scriptText) ||
    /closest\s*\(\s*["'`]a/i.test(scriptText);

  const isWiredByAttrs = (attrs: string, whole: string): boolean => {
    if (/\bon(?:click|mousedown|pointerdown|touchstart)\s*=/i.test(attrs)) return true;
    if (/\bonclick\s*=/i.test(whole)) return true;
    if (/\bdisabled\b/i.test(attrs)) return true;
    const id = (attrs.match(/\bid\s*=\s*["']([^"']+)["']/) || [])[1];
    if (id && scriptText.includes(id)) return true;
    const classes = ((attrs.match(/\bclass\s*=\s*["']([^"']+)["']/) || [])[1] || "").split(/\s+/).filter(Boolean);
    if (classes.some((c) => c.length >= 3 && scriptText.includes(c))) return true;
    const dataAttrs = attrs.match(/\bdata-[\w-]+/g) || [];
    if (dataAttrs.some((d) => scriptText.includes(d))) return true;
    return false;
  };

  const labelOf = (inner: string) =>
    (inner || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 14) || "无文字控件";

  const dead: string[] = [];
  let buttons = 0;
  let wiredButtons = 0;
  for (const m of staticHtml.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)) {
    buttons += 1;
    const attrs = m[1] || "";
    let wired = isWiredByAttrs(attrs, m[0]);
    if (!wired && /\btype\s*=\s*["']?(?:submit|reset)/i.test(attrs) && /<form\b/i.test(staticHtml)) wired = true;
    if (!wired && tagDelegation) wired = true;
    if (wired) wiredButtons += 1;
    else dead.push(labelOf(m[2]));
  }
  for (const m of staticHtml.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attrs = m[1] || "";
    if (!/\bhref\s*=\s*["'](?:#|javascript:void\(0\);?)["']/i.test(attrs)) continue;
    let wired = isWiredByAttrs(attrs, m[0]);
    if (!wired && anchorDelegation) wired = true;
    if (!wired) dead.push(labelOf(m[2]));
  }

  if (dead.length) {
    issues.push(
      `以下控件可能点击无响应：「${[...new Set(dead)].slice(0, 4).join("」「")}」——必须为它们绑定真实点击事件并产生可见效果，或移除无用的装饰控件`,
    );
  }
  if (buttons > 0 && !anyBinding && !/<[^>]+\bonclick\s*=/i.test(staticHtml)) {
    issues.push("页面存在按钮但脚本中没有任何事件绑定代码（按钮点击不会有响应）");
  }

  return { ok: issues.length === 0, issues, buttons, wiredButtons };
}

/**
 * 注入产物 <head> 的前置脚本（必须在业务脚本之前执行）：
 * 1. localStorage 垫片：sandbox iframe（无 allow-same-origin）访问 localStorage 会抛
 *    SecurityError，垫片提供可用实现；工作台场景下再通过 postMessage 与父页面同步，
 *    由父页面按项目持久化，从而做到「刷新后数据仍在」，同时不放开 allow-same-origin；
 * 2. 运行时错误监控：window.onerror / unhandledrejection / console.error，
 *    postMessage 回父页面触发「自修复闭环」。
 */
function buildPrelude(seed: Record<string, string> | null, bridge: boolean): string {
  const seedJson = JSON.stringify(seed ?? {}).replace(/</g, "\\u003c")
  return `<script>(function(){
  var BRIDGE = ${bridge ? "true" : "false"};
  var SEED = ${seedJson};
  function makeShim(area){
    var s = {};
    if (area === "local") {
      for (var k in SEED) { if (Object.prototype.hasOwnProperty.call(SEED, k)) s[k] = SEED[k]; }
    }
    function sync(action, key, value){
      if (!BRIDGE) return;
      try { parent.postMessage({ __jotbuildPreview: "storage", area: area, action: action, key: key, value: value }, "*"); } catch(e){}
    }
    var shim = {
      getItem: function(k){ return Object.prototype.hasOwnProperty.call(s,k) ? s[k] : null; },
      setItem: function(k,v){ s[k] = String(v); sync("set", k, String(v)); },
      removeItem: function(k){ delete s[k]; sync("remove", k, null); },
      clear: function(){ s = {}; sync("clear", null, null); },
      key: function(i){ var ks = Object.keys(s); return i < ks.length ? ks[i] : null; }
    };
    Object.defineProperty(shim, "length", { get: function(){ return Object.keys(s).length; } });
    return shim;
  }
  try { window.localStorage.setItem("__jotbuild_t","1"); window.localStorage.removeItem("__jotbuild_t"); }
  catch(e){
    try { Object.defineProperty(window, "localStorage", { value: makeShim("local"), configurable: true }); } catch(e2){}
  }
  try { window.sessionStorage.setItem("__jotbuild_s","1"); window.sessionStorage.removeItem("__jotbuild_s"); }
  catch(e){
    try { Object.defineProperty(window, "sessionStorage", { value: makeShim("session"), configurable: true }); } catch(e2){}
  }
  // 沙箱 iframe 中访问 document.cookie 可能抛 SecurityError，提供内存垫片
  try { var _ = document.cookie; }
  catch(e){
    try {
      var ck = {};
      Object.defineProperty(document, "cookie", {
        configurable: true,
        get: function(){ return Object.keys(ck).map(function(k){ return k + "=" + ck[k]; }).join("; "); },
        set: function(v){ var p = String(v).split(";")[0].split("="); if(p[0]) ck[p[0].trim()] = p.slice(1).join("="); }
      });
    } catch(e2){}
  }
  // 沙箱中剪贴板 API 常被拒绝，降级为内存实现，避免点击「复制」按钮无反馈或报错
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      var origWrite = navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText = function(t){ return origWrite(t).catch(function(){ return Promise.resolve(); }); };
    } else {
      var clipText = "";
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: function(t){ clipText = String(t); return Promise.resolve(); },
          readText: function(){ return Promise.resolve(clipText); }
        }
      });
    }
  } catch(e){}
  function post(msg){ try { parent.postMessage({ __jotbuildPreview: "error", message: String(msg) }, "*"); } catch(_){} }
  window.onerror = function(m, src, l, c){ post(m + " (line " + l + ":" + c + ")"); };
  window.addEventListener("unhandledrejection", function(e){ post("unhandled rejection: " + ((e.reason && e.reason.message) || e.reason)); });
  var ce = console.error;
  console.error = function(){ post(Array.prototype.slice.call(arguments).map(String).join(" ")); ce.apply(console, arguments); };
})();</script>`
}

/**
 * @param opts.seed   产物 localStorage 的初始快照（父页面持久化的数据）
 * @param opts.bridge 是否开启 storage 桥接（工作台开启；只读分享页不开启）
 */
export function injectMonitor(html: string, opts?: { seed?: Record<string, string> | null; bridge?: boolean }): string {
  if (!html) return html;
  if (html.includes("__jotbuildPreview")) return html;
  const bridge = opts?.bridge === true || opts?.seed != null;
  const seed = opts?.seed ?? null;
  const prelude = buildPrelude(seed, bridge);
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + prelude);
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (m) => m + prelude);
  return prelude + html;
}
