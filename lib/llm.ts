import type OpenAI from "openai";
import { cleanHtml, looksLikeHtml } from "./html";
import type { ResolvedLLM } from "./llm-provider";

export { resolveLLM, resolveCustomLLM, probeModels } from "./llm-provider";
export type { ResolvedLLM, CustomLLMInput, ProbeResult } from "./llm-provider";

type ChatParams = OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming;

type LLMErrorKind = "BALANCE" | "RATE_LIMIT" | "AUTH" | "MODEL_NOT_FOUND";

/** 识别上游模型服务错误类型：区分「服务端余额/充值额度用尽」「限流」「密钥失效」「模型不存在」 */
function classifyLLMError(err: unknown): { kind: LLMErrorKind | null; status?: number; detail: string } {
  const e = (err ?? {}) as { status?: unknown; code?: unknown; type?: unknown; message?: unknown };
  const detail = err instanceof Error ? err.message : typeof e.message === "string" ? e.message : String(err);
  const parsedStatus = typeof e.status === "number" ? e.status : Number((detail.match(/^\s*(\d{3})\b/) ?? [])[1]);
  const status = Number.isFinite(parsedStatus) ? parsedStatus : undefined;
  const code = typeof e.code === "string" ? e.code : "";
  const type = typeof e.type === "string" ? e.type : "";
  const text = `${detail} ${code} ${type}`;

  if (
    status === 402 ||
    /insufficient[_\s-]?(?:balance|quota|credit|funds)|credit balance|out of credits?|exceeded your current quota|quota exceeded|balance is (?:not enough|insufficient)|余额不足|欠费|账户余额|充值额度/i.test(
      text,
    )
  ) {
    return { kind: "BALANCE", status, detail };
  }
  if (status === 429 || /rate[_\s-]?limit|too many requests|resource[_\s-]?exhausted/i.test(text)) {
    return { kind: "RATE_LIMIT", status, detail };
  }
  if (
    status === 401 ||
    status === 403 ||
    /invalid[_\s-]?api[_\s-]?key|incorrect api key|unauthorized|authentication|permission denied|api key.*(?:invalid|expired)/i.test(
      text,
    )
  ) {
    return { kind: "AUTH", status, detail };
  }
  if (
    (status === 400 || status === 404) &&
    /model[_\s-]?not[_\s-]?found|model.*does not exist|unknown model|unsupported model|model_not_exist|no such model/i.test(
      text,
    )
  ) {
    return { kind: "MODEL_NOT_FOUND", status, detail };
  }
  return { kind: null, status, detail };
}

function friendlyLLMMessage(kind: LLMErrorKind, builtinLabel: string | undefined, modelName: string, raw: string): string {
  if (builtinLabel) {
    const name = `内置模型「${builtinLabel}」`;
    if (kind === "BALANCE") {
      return (
        `${name}暂时不可用：服务端 API 账户的充值额度已用尽（厂商原始返回：${raw}）。` +
        `这是站点提供的内置模型服务余额耗尽，不是你的每日使用次数用完。请联系站长充值，或在「模型设置」中填写你自己的 API Key 继续使用（也可以切换其他内置模型）。`
      );
    }
    if (kind === "RATE_LIMIT") {
      return `${name}暂时受限：上游服务商限流或繁忙（厂商原始返回：${raw}）。请稍后重试，或切换其他内置模型，或在「模型设置」中使用自己的 API Key。`;
    }
    if (kind === "AUTH") {
      return `${name}配置异常：服务端 API Key 无效或已失效（厂商原始返回：${raw}）。请联系站长检查服务端密钥配置，或在「模型设置」中使用自己的 API Key。`;
    }
    return `${name}当前不可用：服务商侧不存在该模型或已下线（厂商原始返回：${raw}）。请刷新页面后选择其他内置模型，或联系站长同步模型配置。`;
  }
  const name = `你选择的自定义模型（${modelName}）`;
  if (kind === "BALANCE") {
    return `${name}API 账户余额/充值额度已用尽（厂商原始返回：${raw}）。请前往对应服务商充值，或在「模型设置」中更换 API Key / 模型。`;
  }
  if (kind === "RATE_LIMIT") {
    return `${name}被服务商限流或繁忙（厂商原始返回：${raw}）。请稍后重试，或在「模型设置」中切换其他模型。`;
  }
  if (kind === "AUTH") {
    return `${name}的 API Key 无效或无权限（厂商原始返回：${raw}）。请在「模型设置」中检查并重新填写 API Key。`;
  }
  return `${name}的模型名不存在或当前 API Key 无权访问（厂商原始返回：${raw}）。请在「模型设置」中检查模型名与权限。`;
}

/** 把上游模型服务错误翻译成面向用户的真实原因（区分个人次数限制与服务端余额/密钥/限流问题） */
function normalizeLLMError(err: unknown, llm: ResolvedLLM): Error {
  const { kind, detail } = classifyLLMError(err);
  if (!kind) return err instanceof Error ? err : new Error(String(err));
  const raw = detail.replace(/\s+/g, " ").trim().slice(0, 180);
  const wrapped = new Error(friendlyLLMMessage(kind, llm.builtinLabel, `${llm.providerLabel} / ${llm.model}`, raw));
  wrapped.name = "LLMError";
  return wrapped;
}

/**
 * 统一对话调用：对各家模型的参数差异做一次自动兜底重试
 * （如部分模型只认 max_completion_tokens、不支持 temperature / response_format）。
 */
export async function chatCompletion(llm: ResolvedLLM, body: ChatParams, signal?: AbortSignal) {
  try {
    return await requestChatCompletion(llm, body, signal);
  } catch (err) {
    if (signal?.aborted) throw err;
    throw normalizeLLMError(err, llm);
  }
}

async function requestChatCompletion(llm: ResolvedLLM, body: ChatParams, signal?: AbortSignal) {
  const opts = signal ? { signal } : undefined;
  // 合并内置模型配置的厂商附加参数（如关闭思考模式）
  const requestBody = { ...body, ...(llm.extraBody ?? {}) } as ChatParams;
  try {
    return await llm.client.chat.completions.create(requestBody, opts);
  } catch (err) {
    if (signal?.aborted) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    const next = { ...requestBody } as ChatParams & Record<string, unknown>;
    let changed = false;
    if (next.max_tokens !== undefined && /max_tokens|max_completion_tokens/i.test(msg)) {
      next.max_completion_tokens = next.max_tokens;
      delete next.max_tokens;
      changed = true;
    }
    if (next.temperature !== undefined && /temperature/i.test(msg)) {
      delete next.temperature;
      changed = true;
    }
    if (next.response_format && /response_format|json_object/i.test(msg)) {
      delete next.response_format;
      changed = true;
    }
    // 该模型/厂商不支持附加参数（如 thinking）时去掉后重试一次
    const extraKeys = Object.keys(llm.extraBody ?? {});
    if (extraKeys.length && /thinking|unrecognized request argument|unknown (field|parameter)|extra fields|unsupported/i.test(msg)) {
      for (const k of extraKeys) {
        if (k in next) {
          delete next[k];
          changed = true;
        }
      }
    }
    if (!changed) throw err;
    return await llm.client.chat.completions.create(next, opts);
  }
}

/** 三类典型 prompt 的差异化强约束（S2：可用率 ≥80% 的关键） */
const CATEGORY_RULES: Record<string, string> = {
  landing: `【落地页专项要求】
- 结构完整：导航栏(锚点跳转)、hero 大标题+CTA、至少 3 个特性卡片、社交证明/价格区、页脚。
- 至少一处滚动动效(IntersectionObserver 渐入)与一处 hover 微交互。
- 导航与 CTA 按钮必须真实可用：锚点平滑滚动到对应区块，或弹出可见的交互反馈（如咨询表单/提示），不要做成无响应的装饰按钮。
- 排版有层次：大标题 clamp() 响应式字号、充足的留白与阴影。`,
  tool: `【小工具专项要求】
- 核心功能闭环完整可操作：有输入、有反馈、有状态。
- 用原生 JS 实现，状态用 localStorage 持久化（用 try/catch 包裹），刷新不丢数据。
- 键盘可用性：主要操作支持 Enter 或快捷键。`,
  game: `【小游戏专项要求】
- 必须有 开始/重新开始 按钮、计分、结束判定（胜利或失败）。
- 主循环用 requestAnimationFrame，禁止 while 死循环。
- 键盘(方向键/WASD)或鼠标/触摸操作，375px 手机宽度可玩。`,
  general: `【通用要求】
- 交互完整：按钮可点、状态可变、数据可持久化(localStorage)。
- 空状态与首次引导清晰，不留死按钮。`,
};

export const CODEGEN_SYSTEM = `你是 Jotbuild 智能体的「代码实现」阶段，负责把需求直接实现为一个可独立运行的单文件网页。

【输出格式（必须严格遵守，违反即失败）】
- 只输出一个完整的 HTML 文档：以 <!DOCTYPE html> 开头，以 </html> 结尾。
- 所有 CSS 写在 <style> 内、所有 JS 写在 <script> 内，全部内联。
- 严禁任何外部资源：禁止 <script src="http(s)://...">、<link href="http(s)://...">、@import url(http...)、外链图片/字体/iframe，禁止引用任何本地文件与相对路径资源，也不要在运行时 fetch 外部接口。页面必须在完全断网、无 CDN 的环境下样式与功能都完整可用（图标用内联 SVG，字体用系统字体栈）。
- 不输出 markdown 围栏、不输出任何解释文字。

【交互真实性（硬性验收，逐条自查）】
- 页面中出现的每一个 <button>、可点击卡片、选项卡、输入控件都必须绑定真实事件（推荐在 </body> 前的脚本中用 getElementById + addEventListener，元素 id 与 HTML 一一对应）。
- 点击/输入后必须有可见结果：状态变化、列表更新、计数变化、弹层/提示、游戏状态推进等。
- 禁止出现点了没反应的装饰性按钮；禁止 href="#" 的空链接（除非绑定了事件并 preventDefault）；禁止 TODO、占位函数、空函数体；禁止只写 alert 而没有任何界面状态变化。
- 交付前在脑内逐一点击所有按钮走一遍主流程：新增 → 展示 → 修改 → 删除 / 开始 → 暂停 → 重置，确认每一步都生效。
- 脚本必须等 DOM 就绪再执行（放在 </body> 前，或使用 DOMContentLoaded），避免取不到元素导致整页交互失效。

【运行稳定性（硬性验收）】
- 不依赖任何外部库与外部网络；只用浏览器原生能力（原生 JS、Canvas、CSS）。
- 对 localStorage、navigator.clipboard 等可能受限的 API 用 try/catch 兜底，不能因单点异常让整页脚本中断。
- 所有 querySelector / getElementById 的结果在使用前判空；事件绑定只绑定一次。

【篇幅纪律（重要）】
- 完整闭合优先于堆砌内容：总代码量尽量控制在 450 行以内，避免冗长装饰导致输出被截断。
- 如果内容较多，优先保留主结构、核心交互与关键样式，删去重复的卡片与冗余注释。

【质量要求】
- viewport 正确，375px 手机宽度到桌面宽度都不破版。
- 视觉完成度要高：统一配色变量、间距节奏、圆角阴影，第一眼像真实产品而非模板化的静态演示。
- 代码用 <!-- 区块 --> 注释分节，整洁可读。`;

export function categoryRule(category: string): string {
  return CATEGORY_RULES[category] || CATEGORY_RULES.general;
}

export const PLAN_SYSTEM = `你是 Jotbuild 智能体的「需求理解与规划」阶段。根据用户需求，输出严格的 JSON（不要输出任何其他内容）：
{"title": "项目名(≤12字,中英文均可)", "category": "landing|tool|game|general 之一", "plan": ["步骤1", "步骤2", "步骤3(3-5条，每条≤20字)"]}
判定 category：落地页/官网/首页/宣传→landing；计算器/清单/计时器/转换器/工具→tool；游戏/snake/2048/贪吃蛇/迷宫→game；其余→general。`;

export const REVISE_SYSTEM = `你是 Jotbuild 智能体的「增量改稿」阶段。用户在一个已有的网页应用上提出修改指令，你输出修改后的【完整】HTML 文档。

【改稿纪律（必须遵守）】
- 本次输出必须真实体现用户的新指令，与旧版本存在可验证的差异（结构、样式、逻辑、文案至少一处以上实质变化）。若你输出的文档与旧版本完全相同，视为失败。
- 若用户指令只是局部调整（改颜色/文案/样式/加小功能）：只改相关部分，其余结构、样式、脚本保持原样，但改动必须明确落地。
- 若用户指令是新增功能、修复问题、或要求换方向/重做/替换成另一个应用：必须按新指令实质性修改甚至重写对应代码，绝不能原样返回旧版本。
- 用户指令优先级最高：当指令与旧代码冲突时以新指令为准；改稿时不得破坏旧版本已有的可用功能与交互。
- 用户说「修复 / 没反应 / 不对」时：先找出旧代码中对应的缺陷根因（如未绑定事件、取不到元素、状态未更新），直接把代码改对，而不是只改文案。
- 保持单个自包含 HTML 文档（内联 CSS/JS），严禁引入任何外部 CDN、外链脚本/样式/字体/图片，也不要在运行时 fetch 外部接口。
- 新增或修改的交互控件必须绑定真实事件并有可见反馈，不留死按钮、空链接和占位函数。
- 输出格式：<!DOCTYPE html> 开头、</html> 结尾，无围栏、无解释文字。
- 输出前自查：本次指令要求的每一点都已落实；所有按钮与输入控件都有事件绑定；代码完整闭合到 </html>。
- 控制篇幅：不要在改稿时大幅膨胀代码，保证完整输出到 </html>。`;

export const FIX_SYSTEM = `你是 Jotbuild 智能体的「自检修复」阶段。用户提供的网页存在运行时错误或交互缺陷。请定位并修复问题，输出修复后的完整 HTML 文档。

【修复纪律（必须遵守）】
- 针对报错或检查出的问题做精准修复，同时不得破坏已有功能与视觉。
- 常见原因：元素未定义、DOM 查询时机早于渲染、id 不一致、变量拼写、缺失 null 判断、按钮未绑定事件——对症补齐即可。
- 严禁引入任何外部资源（CDN 脚本、外链样式/字体/图片），保持单个自包含 HTML 文档。
- 修复后确保页面中所有按钮/输入控件都有真实事件绑定并产生可见反馈。
- 输出格式：<!DOCTYPE html> 开头、</html> 结尾，无围栏、无解释文字。`;

/**
 * 调用 LLM 生成完整 HTML，并兜住「输出被 max_tokens 截断」的失败模式：
 * 1) 首次调用；
 * 2) 若 finish_reason=length（截断），让模型从断点续写补齐（最多 2 次）；
 * 3) 仍不是合法 HTML，则要求更精简地重写一次。
 * 返回清洗后的 html 与累计 tokens（prompt + completion）。
 */
export async function completeHtml(
  llm: ResolvedLLM,
  system: string,
  user: string,
  opts?: { temperature?: number; signal?: AbortSignal },
): Promise<{ html: string; tokens: number }> {
  let tokens = 0;
  const temperature = opts?.temperature ?? 0.3;
  const signal = opts?.signal;
  type Msg = { role: "system" | "user" | "assistant"; content: string };
  const call = async (messages: Msg[]) => {
    const res = await chatCompletion(
      llm,
      {
        model: llm.model,
        max_tokens: llm.maxTokens,
        temperature,
        messages,
      },
      signal,
    );
    tokens += (res.usage?.completion_tokens ?? 0) + (res.usage?.prompt_tokens ?? 0);
    return {
      content: res.choices[0]?.message?.content ?? "",
      finish: res.choices[0]?.finish_reason ?? null,
    };
  };

  const first = await call([
    { role: "system", content: system },
    { role: "user", content: user },
  ]);
  let raw = first.content;
  let finish = first.finish;
  let html = cleanHtml(raw);

  // 续写补齐截断
  for (let i = 0; i < 2 && finish === "length"; i++) {
    const cont = await call([
      { role: "system", content: system },
      { role: "user", content: user },
      { role: "assistant", content: raw },
      {
        role: "user",
        content: "你的输出在上文结尾处被截断了。请直接从截断处继续输出剩余代码（不要重复已输出的内容，不要加解释文字或围栏），直到 </html> 结束。",
      },
    ]);
    const piece = cont.content.replace(/^```(?:html|htm)?\s*\n?/i, "").replace(/\n?```\s*$/i, "");
    raw = raw + piece;
    finish = cont.finish;
    html = cleanHtml(raw);
  }

  // 仍不合法（格式错误或截断未补齐）：精简重写一次
  if (!looksLikeHtml(html)) {
    const retry = await call([
      { role: "system", content: system },
      {
        role: "user",
        content: `${user}\n\n注意：上一次输出过长被截断或格式不合法。请重新输出一份更精简但完整的 HTML 文档：压缩非必要样式与重复内容，总行数控制在 400 行以内；所有样式脚本内联、禁止外部资源；所有按钮与输入控件都必须绑定真实事件；务必以 </html> 结尾，不要输出任何解释文字。`,
      },
    ]);
    html = cleanHtml(retry.content);
  }

  return { html, tokens };
}
