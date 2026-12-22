import OpenAI from "openai";
import { cleanHtml, looksLikeHtml } from "./html";

const MODEL = process.env.DEEPSEEK_MODEL || "deepseek-chat";
const MAX_TOKENS = Number(process.env.MAX_TOKENS || 8192);

export function getClient(): OpenAI | null {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey || apiKey.startsWith("sk-xxx")) return null;
  return new OpenAI({
    apiKey,
    baseURL: process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com",
    timeout: 240_000,
    maxRetries: 1,
  });
}

export function model(): string {
  return MODEL;
}

export function maxTokens(): number {
  return MAX_TOKENS;
}

/** 三类典型 prompt 的差异化强约束（S2：可用率 ≥80% 的关键） */
const CATEGORY_RULES: Record<string, string> = {
  landing: `【落地页专项要求】
- 结构完整：导航栏(锚点跳转)、hero 大标题+CTA、至少 3 个特性卡片、社交证明/价格区、页脚。
- 至少一处滚动动效(IntersectionObserver 渐入)与一处 hover 微交互。
- 排版有层次：大标题 clamp() 响应式字号、充足的留白与阴影。`,
  tool: `【小工具专项要求】
- 核心功能闭环完整可操作：有输入、有反馈、有状态。
- 用原生 JS 实现，状态用 localStorage 持久化，刷新不丢数据。
- 键盘可用性：主要操作支持 Enter 或快捷键。`,
  game: `【小游戏专项要求】
- 必须有 开始/重新开始 按钮、计分、结束判定（胜利或失败）。
- 主循环用 requestAnimationFrame，禁止 while 死循环。
- 键盘(方向键/WASD)或鼠标/触摸操作，375px 手机宽度可玩。`,
  general: `【通用要求】
- 交互完整：按钮可点、状态可变、数据可持久化(localStorage)。
- 空状态与首次引导清晰，不留死按钮。`,
};

export const CODEGEN_SYSTEM = `你是 Atoms 智能体的「代码实现」阶段，负责把需求直接实现为一个可独立运行的单文件网页。

【输出格式（必须严格遵守，违反即失败）】
- 只输出一个完整的 HTML 文档：以 <!DOCTYPE html> 开头，以 </html> 结尾。
- 所有 CSS 写在 <style> 内、所有 JS 写在 <script> 内，全部内联；禁止引用任何本地文件与相对路径资源。
- 允许少量公共 CDN（fonts.googleapis.com、cdn.tailwindcss.com、cdnjs.cloudflare.com、unpkg.com）。
- 不输出 markdown 围栏、不输出任何解释文字。

【篇幅纪律（重要）】
- 完整闭合优先于堆砌内容：总代码量尽量控制在 450 行以内，避免冗长装饰导致输出被截断。
- 如果内容较多，优先保留主结构、核心交互与关键样式，删去重复的卡片与冗余注释。

【质量要求】
- viewport 正确，375px 手机宽度到桌面宽度都不破版。
- 视觉完成度要高：统一配色变量、间距节奏、圆角阴影，第一眼像真实产品而非课堂作业。
- 交互逻辑用原生 JS 实现，真实可用，没有死链与占位 alert 之外的关键路径。
- 代码用 <!-- 区块 --> 注释分节，整洁可读。`;

export function categoryRule(category: string): string {
  return CATEGORY_RULES[category] || CATEGORY_RULES.general;
}

export const PLAN_SYSTEM = `你是 Atoms 智能体的「需求理解与规划」阶段。根据用户需求，输出严格的 JSON（不要输出任何其他内容）：
{"title": "项目名(≤12字,中英文均可)", "category": "landing|tool|game|general 之一", "plan": ["步骤1", "步骤2", "步骤3(3-5条，每条≤20字)"]}
判定 category：落地页/官网/首页/宣传→landing；计算器/清单/计时器/转换器/工具→tool；游戏/snake/2048/贪吃蛇/迷宫→game；其余→general。`;

export const REVISE_SYSTEM = `你是 Atoms 智能体的「增量改稿」阶段。用户在一个已有的网页应用上提出修改指令，你输出修改后的【完整】HTML 文档。

【改稿纪律（必须遵守）】
- 若用户指令只是局部调整（改颜色/文案/样式/加小功能）：只改相关部分，其余结构、样式、脚本保持原样。
- 若用户指令是新增功能，或要求换方向/重做/替换成另一个应用：必须按新指令实质性修改甚至重写对应代码，绝不能原样返回旧版本。
- 用户指令优先级最高：当指令与旧代码冲突时以新指令为准。
- 保持单个自包含 HTML 文档（内联 CSS/JS），除非用户要求否则不新增外部依赖。
- 输出格式：<!DOCTYPE html> 开头、</html> 结尾，无围栏、无解释文字。
- 控制篇幅：不要在改稿时大幅膨胀代码，保证完整输出到 </html>。`;

export const FIX_SYSTEM = `你是 Atoms 智能体的「自检修复」阶段。用户提供的网页存在运行时报错。请定位并修复错误，输出修复后的完整 HTML 文档。

【修复纪律（必须遵守）】
- 只针对报错做最小修复，禁止重写无关部分。
- 常见原因：元素未定义、DOM 查询时机早于渲染、变量拼写、缺失 null 判断——对症补齐即可。
- 输出格式：<!DOCTYPE html> 开头、</html> 结尾，无围栏、无解释文字。`;

/**
 * 调用 LLM 生成完整 HTML，并兜住「输出被 max_tokens 截断」的失败模式：
 * 1) 首次调用；
 * 2) 若 finish_reason=length（截断），让模型从断点续写补齐（最多 2 次）；
 * 3) 仍不是合法 HTML，则要求更精简地重写一次。
 * 返回清洗后的 html 与累计 tokens（prompt + completion）。
 */
export async function completeHtml(
  client: OpenAI,
  system: string,
  user: string,
): Promise<{ html: string; tokens: number }> {
  let tokens = 0;
  type Msg = { role: "system" | "user" | "assistant"; content: string };
  const call = async (messages: Msg[]) => {
    const res = await client.chat.completions.create({ model: model(), max_tokens: maxTokens(), messages });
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
        content: `${user}\n\n注意：上一次输出过长被截断或格式不合法。请重新输出一份更精简但完整的 HTML 文档：压缩非必要样式与重复内容，总行数控制在 400 行以内，务必以 </html> 结尾，不要输出任何解释文字。`,
      },
    ]);
    html = cleanHtml(retry.content);
  }

  return { html, tokens };
}
