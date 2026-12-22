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

/**
 * 注入产物 <head> 的前置脚本（必须在业务脚本之前执行）：
 * 1. localStorage 内存垫片：sandbox iframe（无 allow-same-origin）访问 localStorage 会抛
 *    SecurityError，垫片让产物内持久化逻辑在预览态正常工作；
 * 2. 运行时错误监控：window.onerror / unhandledrejection / console.error，
 *    postMessage 回父页面触发「自修复闭环」。
 */
const PRELUDE = `<script>(function(){
  try { window.localStorage.setItem("__atoms_t","1"); window.localStorage.removeItem("__atoms_t"); }
  catch(e){
    var s = {};
    var shim = {
      getItem: function(k){ return Object.prototype.hasOwnProperty.call(s,k) ? s[k] : null; },
      setItem: function(k,v){ s[k] = String(v); },
      removeItem: function(k){ delete s[k]; },
      clear: function(){ s = {}; },
      key: function(i){ var ks = Object.keys(s); return i < ks.length ? ks[i] : null; }
    };
    Object.defineProperty(shim, "length", { get: function(){ return Object.keys(s).length; } });
    try { Object.defineProperty(window, "localStorage", { value: shim, configurable: true }); } catch(e2){}
  }
  function post(msg){ try { parent.postMessage({ __atomsPreview: "error", message: String(msg) }, "*"); } catch(_){} }
  window.onerror = function(m, src, l, c){ post(m + " (line " + l + ":" + c + ")"); };
  window.addEventListener("unhandledrejection", function(e){ post("unhandled rejection: " + ((e.reason && e.reason.message) || e.reason)); });
  var ce = console.error;
  console.error = function(){ post(Array.prototype.slice.call(arguments).map(String).join(" ")); ce.apply(console, arguments); };
})();</script>`;

export function injectMonitor(html: string): string {
  if (!html) return html;
  if (html.includes("__atomsPreview") || html.includes("__atoms_t")) return html;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + PRELUDE);
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (m) => m + PRELUDE);
  return PRELUDE + html;
}
