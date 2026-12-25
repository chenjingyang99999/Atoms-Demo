/**
 * 大模型厂商注册表（前后端共用，纯数据，无服务端依赖）。
 * 服务端用它自动识别厂商/模型；前端「模型设置」用它做厂商预设。
 */

export interface ProviderSpec {
  id: string;
  label: string;
  /** OpenAI 兼容接口地址 */
  baseURL: string;
  /** 拿不到 /models 列表时的默认模型 */
  defaultModel: string;
  /** Key 特征前缀：能唯一确定厂商时直接采用，不再探测 */
  keyPatterns?: RegExp[];
  /** 从 /models 列表里挑模型时的偏好顺序（先匹配者优先） */
  preferModels?: RegExp[];
  /** 是否参与「未知 Key 自动探测」 */
  probe?: boolean;
  /** 前端表单里 Key 输入框的占位提示 */
  keyPlaceholder?: string;
}

export const PROVIDERS: ProviderSpec[] = [
  {
    id: "deepseek",
    label: "DeepSeek",
    baseURL: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    keyPatterns: [/^sk-[a-f0-9]{32}$/i],
    preferModels: [/^deepseek-chat$/, /^deepseek-v\d/, /^deepseek-reasoner$/],
    keyPlaceholder: "sk-...",
  },
  {
    id: "openai",
    label: "OpenAI",
    baseURL: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
    keyPatterns: [/^sk-(proj|svcacct|admin)-/],
    preferModels: [/^gpt-4o-mini$/, /^gpt-4\.1-mini$/, /^gpt-4o$/, /^gpt-4\.1$/, /^gpt-5-mini$/, /^gpt-5$/],
    keyPlaceholder: "sk-proj-... / sk-...",
  },
  {
    id: "anthropic",
    label: "Anthropic Claude",
    baseURL: "https://api.anthropic.com/v1",
    defaultModel: "claude-sonnet-4-5",
    keyPatterns: [/^sk-ant-/],
    preferModels: [/^claude-sonnet-4-5/, /^claude-sonnet-4/, /^claude-3-7-sonnet/, /^claude-3-5-sonnet/, /^claude-sonnet/, /^claude-haiku/, /^claude/],
    keyPlaceholder: "sk-ant-...",
  },
  {
    id: "gemini",
    label: "Google Gemini",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
    defaultModel: "gemini-2.0-flash",
    keyPatterns: [/^AIza/],
    preferModels: [/^gemini-2\.5-flash$/, /^gemini-2\.0-flash$/, /^gemini-1\.5-flash$/, /^gemini-2\.5-pro$/, /^gemini/],
    keyPlaceholder: "AIza...",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    baseURL: "https://openrouter.ai/api/v1",
    defaultModel: "deepseek/deepseek-chat",
    keyPatterns: [/^sk-or-v1-/],
    preferModels: [/^deepseek\/deepseek-chat$/, /^openai\/gpt-4o-mini$/, /^anthropic\/claude-sonnet-4/, /^google\/gemini-2\.5-flash/],
    keyPlaceholder: "sk-or-v1-...",
  },
  {
    id: "moonshot",
    label: "Moonshot (Kimi)",
    baseURL: "https://api.moonshot.cn/v1",
    defaultModel: "moonshot-v1-8k",
    preferModels: [/^kimi-k2/, /^moonshot-v1-8k$/, /^moonshot-v1/, /^kimi/],
    keyPlaceholder: "sk-...",
  },
  {
    id: "qwen",
    label: "通义千问",
    baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen-plus",
    preferModels: [/^qwen-plus$/, /^qwen-max$/, /^qwen-turbo$/, /^qwen/],
    keyPlaceholder: "sk-...",
  },
  {
    id: "zhipu",
    label: "智谱 GLM",
    baseURL: "https://open.bigmodel.cn/api/paas/v4",
    defaultModel: "glm-4-flash",
    keyPatterns: [/^[0-9a-f]{32}\.[A-Za-z0-9]+$/i],
    preferModels: [/^glm-4-flash$/, /^glm-4-plus$/, /^glm-4/, /^glm/],
    keyPlaceholder: "id.secret",
  },
  {
    id: "siliconflow",
    label: "SiliconFlow",
    baseURL: "https://api.siliconflow.cn/v1",
    defaultModel: "Qwen/Qwen2.5-7B-Instruct",
    preferModels: [/deepseek-v3/i, /^Qwen\/Qwen2\.5-7B-Instruct$/i, /^Qwen\//i],
    keyPlaceholder: "sk-...",
  },
  {
    id: "groq",
    label: "Groq",
    baseURL: "https://api.groq.com/openai/v1",
    defaultModel: "llama-3.3-70b-versatile",
    keyPatterns: [/^gsk_/],
    preferModels: [/^llama-3\.3-70b-versatile$/, /^llama-3\.1-70b-versatile$/, /^llama-3\.1-8b-instant$/, /^llama/],
    keyPlaceholder: "gsk_...",
  },
  {
    id: "xai",
    label: "xAI Grok",
    baseURL: "https://api.x.ai/v1",
    defaultModel: "grok-3-mini",
    keyPatterns: [/^xai-/],
    preferModels: [/^grok-3-mini$/, /^grok-3$/, /^grok-2/, /^grok/],
    keyPlaceholder: "xai-...",
  },
  {
    id: "ollama",
    label: "Ollama (本地模型)",
    baseURL: "http://localhost:11434/v1",
    defaultModel: "",
    probe: false,
    keyPlaceholder: "ollama（本地模型随便填，如 ollama）",
  },
  {
    id: "compatible",
    label: "自定义 (OpenAI 兼容)",
    baseURL: "",
    defaultModel: "",
    probe: false,
    keyPlaceholder: "该中转/自建服务的 API Key",
  },
];

/** 明显不是对话生成的模型（向量/语音/画图/重排等），自动选模型时跳过 */
export const NON_CHAT_MODEL =
  /(embed|rerank|whisper|tts|dall-e|moderation|transcrib|speech|realtime|audio|image|video|sora|flux|stable-diffusion|sd3|^bge-|^gte-)/i;

export function findProvider(id: string): ProviderSpec | undefined {
  return PROVIDERS.find((p) => p.id === id);
}

/** 把界面展示用的模型标签拼出来 */
export function providerLabel(providerId: string): string {
  if (providerId === "auto") return "自动识别"
  return findProvider(providerId)?.label ?? providerId
}
