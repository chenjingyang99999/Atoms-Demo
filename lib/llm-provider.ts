import OpenAI from "openai";
import { PROVIDERS, NON_CHAT_MODEL, findProvider, type ProviderSpec } from "./providers";

/**
 * 大模型接入：两种模式并存
 *
 * 1) 站点默认模型（服务端环境变量，站点管理员承担费用，Key 永不下发）：
 *    .env.local 只需写一个 LLM_API_KEY（可选 LLM_PROVIDER / LLM_BASE_URL / LLM_MODEL），项目自动识别厂商与可用模型：
 *    - 显式 LLM_PROVIDER / LLM_BASE_URL 优先；
 *    - 其次按 Key 特征前缀匹配已知厂商（如 sk-ant-、AIza、sk-or-v1-、gsk_）；
 *    - 无法直接判断时，用该 Key 并行探测各厂商的 /models 接口，哪个返回 200 就用哪家；
 *    - 模型名未指定时从 /models 里按偏好挑一个可用的对话模型；
 *    兼容旧变量 DEEPSEEK_API_KEY / DEEPSEEK_BASE_URL / DEEPSEEK_MODEL。
 *
 * 2) 用户自配模型（BYOK，用户在界面添加，可配置 N 个并在对话框切换）：
 *    Key 只存在用户浏览器本地（见 lib/model-config.ts），不落服务端数据库也不写日志；
 *    每次生成/改稿时由前端随 HTTPS 请求临时传入，服务端仅在本次请求内存中使用。
 */

export interface ResolvedLLM {
  provider: string;
  providerLabel: string;
  model: string;
  baseURL: string;
  /** 仅服务端内存中使用，绝不序列化返回给前端 */
  apiKey: string;
  maxTokens: number;
  client: OpenAI;
  /** 附加到对话请求体的厂商参数（如 { thinking: { type: "disabled" } }），内置模型可在 jotbuild.models.json 中配置 */
  extraBody?: Record<string, unknown>;
  /** 内置模型的展示名（仅内置模型设置），用于把上游错误翻译成面向用户的真实原因 */
  builtinLabel?: string;
}

export type LLMResolution =
  | { ok: true; llm: ResolvedLLM }
  | { ok: false; code: "NO_KEY" | "UNKNOWN_PROVIDER" | "BAD_CONFIG"; message: string };

interface ModelList {
  ok: boolean;
  models: string[];
}

const PROBE_TIMEOUT_MS = 4500;

function maxTokensFromEnv(): number {
  return Number(process.env.MAX_TOKENS || 8192) || 8192;
}

function extractModelIds(json: unknown): string[] {
  const obj = (json ?? {}) as Record<string, unknown>;
  const arr: unknown[] = Array.isArray(json)
    ? json
    : Array.isArray(obj.data)
      ? (obj.data as unknown[])
      : Array.isArray(obj.models)
        ? (obj.models as unknown[])
        : [];
  const ids: string[] = [];
  for (const item of arr) {
    if (typeof item === "string") {
      ids.push(item);
    } else if (item && typeof item === "object") {
      const o = item as Record<string, unknown>;
      const id = typeof o.id === "string" ? o.id : typeof o.name === "string" ? o.name : "";
      if (id) ids.push(id);
    }
  }
  return ids;
}

/** 返回可用的对话模型 id 列表；请求失败返回 null */
export async function listChatModels(providerId: string, baseURL: string, key: string): Promise<string[] | null> {
  const spec =
    findProvider(providerId) ?? ({ id: providerId, label: providerId, baseURL, defaultModel: "" } as ProviderSpec);
  const r = await listModels(spec, baseURL, key);
  if (!r.ok) return null;
  return r.models.filter((id) => id && !NON_CHAT_MODEL.test(id));
}

/** 构造 OpenAI 兼容客户端（供内置模型与自定义模型共用） */
export function createLLMClient(apiKey: string, baseURL: string): OpenAI {
  return new OpenAI({
    apiKey,
    baseURL,
    timeout: 240_000,
    maxRetries: 1,
  });
}

/** GET <baseURL>/models，用于验证 Key 有效性与列出可用模型 */
async function listModels(spec: ProviderSpec, baseURL: string, key: string): Promise<ModelList> {
  const url = baseURL.replace(/\/+$/, "") + "/models";
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${key}`,
      Accept: "application/json",
    };
    if (spec.id === "anthropic") {
      // Anthropic 的 /v1/models 需要原生鉴权头
      headers["x-api-key"] = key;
      headers["anthropic-version"] = "2023-06-01";
    }
    const res = await fetch(url, { method: "GET", headers, signal: ctrl.signal, cache: "no-store" });
    if (!res.ok) return { ok: false, models: [] };
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      /* 200 但非 JSON 也视为 Key 有效 */
    }
    return { ok: true, models: extractModelIds(json) };
  } catch {
    return { ok: false, models: [] };
  } finally {
    clearTimeout(timer);
  }
}

function pickModel(spec: ProviderSpec, models: string[]): string | undefined {
  const chat = models.filter((id) => id && !NON_CHAT_MODEL.test(id));
  for (const re of spec.preferModels ?? []) {
    const hit = chat.find((id) => re.test(id));
    if (hit) return hit;
  }
  return chat[0];
}

function hostOf(url: string): string {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return "";
  }
}

function providerByHost(baseURL: string): ProviderSpec | undefined {
  const host = hostOf(baseURL);
  if (!host) return undefined;
  return PROVIDERS.find((p) => hostOf(p.baseURL) === host);
}

/** Key 是否像占位符（例如 .env.example 里的 sk-xxxxxxxx） */
function looksLikePlaceholder(key: string): boolean {
  const bare = key.replace(/^sk-/, "");
  return !bare || /^x{4,}/i.test(bare) || bare.includes("xxxxxxxx");
}

/**
 * 校验并归一化用户自定义的 Base URL。
 * 服务端会向该地址发起请求，因此只允许 https 公网地址；本地 Ollama 例外允许 localhost。
 */
export function normalizeBaseURL(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  try {
    const u = new URL(s);
    if (u.username || u.password) return null;
    const host = u.hostname.toLowerCase();
    const isLocal = host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
    if (u.protocol === "https:") return s.replace(/\/+$/, "");
    if (u.protocol === "http:" && isLocal) return s.replace(/\/+$/, "");
    return null;
  } catch {
    return null;
  }
}

function fail(code: "NO_KEY" | "UNKNOWN_PROVIDER" | "BAD_CONFIG", message: string): LLMResolution {
  return { ok: false, code, message };
}

// 站点默认模型识别结果按配置签名缓存（探测成功永久缓存，失败缓存 15s 避免每次请求都等超时）
let cached: { sig: string; at: number; result: LLMResolution } | null = null;
let inflight: { sig: string; promise: Promise<LLMResolution> } | null = null;

/** 识别站点默认模型（服务端 LLM_API_KEY / 旧 DEEPSEEK_* 变量） */
export async function resolveLLM(): Promise<LLMResolution> {
  const key = (process.env.LLM_API_KEY || process.env.DEEPSEEK_API_KEY || "").trim();
  const envBaseURL = (process.env.LLM_BASE_URL || process.env.DEEPSEEK_BASE_URL || "").trim();
  const envModel = (process.env.LLM_MODEL || process.env.DEEPSEEK_MODEL || "").trim();
  const envProvider = (process.env.LLM_PROVIDER || "").trim().toLowerCase();
  const maxTokens = maxTokensFromEnv();

  if (!key || looksLikePlaceholder(key)) {
    return fail(
      "NO_KEY",
      "服务端未配置默认模型：请在 .env.local 填入 LLM_API_KEY（站点默认模型），或者在页面左下角「模型设置」中添加你自己的 API Key。",
    );
  }

  const sig = [key, envBaseURL, envModel, envProvider, maxTokens].join("|");
  if (cached && cached.sig === sig && (cached.result.ok || Date.now() - cached.at < 15_000)) {
    return cached.result;
  }
  if (inflight && inflight.sig === sig) return inflight.promise;

  const promise = (async (): Promise<LLMResolution> => {
    const done = (result: LLMResolution): LLMResolution => {
      cached = { sig, at: Date.now(), result };
      return result;
    };

    let spec: ProviderSpec | undefined;
    let baseURL = envBaseURL;
    let models: string[] = [];

    // 1) 显式指定厂商
    if (envProvider) {
      if (envProvider === "compatible" || envProvider === "custom") {
        if (!baseURL) {
          return done(
            fail("UNKNOWN_PROVIDER", "已指定 LLM_PROVIDER=compatible，但缺少 LLM_BASE_URL。请填入任意 OpenAI 兼容接口地址，例如 https://your-api.example.com/v1。"),
          );
        }
        spec = { id: "compatible", label: "自定义模型", baseURL, defaultModel: envModel };
      } else {
        spec = findProvider(envProvider);
        if (!spec) {
          return done(
            fail(
              "UNKNOWN_PROVIDER",
              `无法识别的 LLM_PROVIDER=${envProvider}。可用值：${PROVIDERS.map((p) => p.id).join(" / ")}；或直接删掉 LLM_PROVIDER 让项目自动识别。`,
            ),
          );
        }
        if (!baseURL) baseURL = spec.baseURL;
      }
    }

    // 2) 显式填了 LLM_BASE_URL（任意 OpenAI 兼容接口）
    if (!spec && baseURL) {
      spec = providerByHost(baseURL) ?? { id: "compatible", label: "自定义模型", baseURL, defaultModel: envModel };
    }

    // 3) 按 Key 特征前缀匹配唯一厂商
    if (!spec) {
      const matched = PROVIDERS.find((p) => p.keyPatterns?.some((re) => re.test(key)));
      if (matched) {
        spec = matched;
        baseURL = matched.baseURL;
      }
    }

    // 4) 无法直接判断：并行探测各厂商 /models，谁认这个 Key 就用谁
    if (!spec) {
      const candidates = PROVIDERS.filter((p) => p.probe !== false);
      const probeResults = await Promise.all(
        candidates.map(async (p) => ({ p, r: await listModels(p, p.baseURL, key) })),
      );
      const winner = probeResults.find((x) => x.r.ok);
      if (!winner) {
        return done(
          fail(
            "UNKNOWN_PROVIDER",
            "无法根据该 API Key 自动识别模型厂商（已探测 DeepSeek / OpenAI / Claude / Gemini / OpenRouter / Moonshot / 通义 / 智谱 / SiliconFlow / Groq / xAI）。" +
              "请在 .env.local 中补充 LLM_BASE_URL 和 LLM_MODEL（任意 OpenAI 兼容接口均可），或指定 LLM_PROVIDER。",
          ),
        );
      }
      spec = winner.p;
      baseURL = winner.p.baseURL;
      models = winner.r.models;
    }

    // 确定模型：显式 LLM_MODEL 优先，否则从 /models 里挑，最后回退厂商默认模型
    let model = envModel;
    if (!model) {
      if (!models.length) models = (await listModels(spec, baseURL, key)).models;
      model = pickModel(spec, models) ?? spec.defaultModel;
    }
    if (!model) {
      return done(
        fail(
          "UNKNOWN_PROVIDER",
          "已识别模型服务商，但无法自动确定模型名。请在 .env.local 中补充 LLM_MODEL=模型名（可用模型可查看服务商的 /models 接口）。",
        ),
      );
    }

    const client = new OpenAI({
      apiKey: key,
      baseURL,
      timeout: 240_000,
      maxRetries: 1,
    });

    return done({
      ok: true,
      llm: {
        provider: spec.id,
        providerLabel: spec.label,
        model,
        baseURL,
        apiKey: key,
        maxTokens,
        client,
      },
    });
  })();

  inflight = { sig, promise };
  try {
    return await promise;
  } finally {
    if (inflight && inflight.sig === sig) inflight = null;
  }
}

export interface CustomLLMInput {
  apiKey?: string;
  provider?: string;
  baseURL?: string;
  model?: string;
}

/**
 * 用用户自配模型构建本次请求的 LLM 客户端。
 * 不做跨请求缓存，避免在服务端内存中长时间保留用户 Key。
 */
export function resolveCustomLLM(input: CustomLLMInput): LLMResolution {
  const key = (input.apiKey || "").trim();
  if (!key || looksLikePlaceholder(key)) {
    return fail("BAD_CONFIG", "所选自定义模型缺少 API Key，请打开「模型设置」重新填写。");
  }
  if (key.length > 500) return fail("BAD_CONFIG", "API Key 格式异常");

  const model = (input.model || "").trim().slice(0, 200);
  const providerId = (input.provider || "").trim().toLowerCase();

  let baseURL = "";
  if ((input.baseURL || "").trim()) {
    const norm = normalizeBaseURL(input.baseURL!);
    if (!norm) {
      return fail("BAD_CONFIG", "Base URL 仅支持 https:// 公网地址（本地 Ollama 可使用 http://localhost）");
    }
    baseURL = norm;
  }

  let spec: ProviderSpec | undefined;
  if (providerId && providerId !== "compatible" && providerId !== "auto") {
    spec = findProvider(providerId);
    if (!spec) return fail("BAD_CONFIG", `不支持的模型厂商：${providerId}`);
    if (!baseURL) baseURL = spec.baseURL;
  } else if (baseURL) {
    spec = providerByHost(baseURL) ?? { id: "compatible", label: "自定义模型", baseURL, defaultModel: "" };
  } else {
    const matched = PROVIDERS.find((p) => p.keyPatterns?.some((re) => re.test(key)));
    if (!matched || !matched.baseURL) {
      return fail("BAD_CONFIG", "无法识别该模型厂商，请在「模型设置」中选择厂商或填写 Base URL。");
    }
    spec = matched;
    baseURL = matched.baseURL;
  }

  const finalModel = model || spec.defaultModel;
  if (!finalModel) {
    return fail("BAD_CONFIG", "缺少模型名称，请在「模型设置」中填写模型名。");
  }

  const client = new OpenAI({
    apiKey: key,
    baseURL,
    timeout: 240_000,
    maxRetries: 1,
  });

  return {
    ok: true,
    llm: {
      provider: spec.id,
      providerLabel: spec.label,
      model: finalModel,
      baseURL,
      apiKey: key,
      maxTokens: maxTokensFromEnv(),
      client,
    },
  };
}

export interface ProbeResult {
  ok: true;
  provider: string;
  providerLabel: string;
  baseURL: string;
  models: string[];
  suggested: string;
}

/**
 * 「自动识别」：用用户填的 Key（可选厂商 / Base URL）探测出厂商与可用模型列表。
 * 只在本次请求内存中使用 Key，不落库、不写日志、不回显 Key。
 */
export async function probeModels(input: {
  apiKey?: string;
  provider?: string;
  baseURL?: string;
}): Promise<ProbeResult | { ok: false; message: string }> {
  const key = (input.apiKey || "").trim();
  if (!key || looksLikePlaceholder(key)) {
    return { ok: false, message: "请先填写有效的 API Key" };
  }
  if (key.length > 500) return { ok: false, message: "API Key 格式异常" };

  const providerId = (input.provider || "").trim().toLowerCase();
  const rawBase = (input.baseURL || "").trim();
  let baseURL = "";
  if (rawBase) {
    const norm = normalizeBaseURL(rawBase);
    if (!norm) return { ok: false, message: "Base URL 仅支持 https:// 公网地址（本地 Ollama 可使用 http://localhost）" };
    baseURL = norm;
  }

  const finish = async (spec: ProviderSpec, base: string): Promise<ProbeResult | { ok: false; message: string }> => {
    const r = await listModels(spec, base, key);
    if (!r.ok) {
      // 部分厂商（如智谱）可能不提供 /models：只要给了明确厂商/地址，仍允许沿用默认模型
      if (spec.defaultModel) {
        return {
          ok: true,
          provider: spec.id,
          providerLabel: spec.label,
          baseURL: base,
          models: [spec.defaultModel],
          suggested: spec.defaultModel,
        };
      }
      return {
        ok: false,
        message: `无法用该 Key 访问 ${spec.label} 的模型列表接口，请检查 Key 与 Base URL 是否正确。`,
      };
    }
    const chatModels = r.models.filter((id) => id && !NON_CHAT_MODEL.test(id));
    const suggested = pickModel(spec, r.models) ?? "";
    return {
      ok: true,
      provider: spec.id,
      providerLabel: spec.label,
      baseURL: base,
      models: chatModels.slice(0, 60),
      suggested,
    };
  };

  // 显式厂商
  if (providerId && providerId !== "compatible" && providerId !== "auto") {
    const spec = findProvider(providerId);
    if (!spec) return { ok: false, message: `不支持的模型厂商：${providerId}` };
    return finish(spec, baseURL || spec.baseURL);
  }

  // 自定义 Base URL（OpenAI 兼容）
  if (baseURL) {
    const spec = providerByHost(baseURL) ?? { id: "compatible", label: "自定义 (OpenAI 兼容)", baseURL, defaultModel: "" };
    return finish(spec, baseURL);
  }

  // 自动：先看 Key 特征
  const byKey = PROVIDERS.find((p) => p.keyPatterns?.some((re) => re.test(key)));
  if (byKey) return finish(byKey, byKey.baseURL);

  // 自动：并行探测各家 /models
  const candidates = PROVIDERS.filter((p) => p.probe !== false);
  const results = await Promise.all(candidates.map(async (p) => ({ p, r: await listModels(p, p.baseURL, key) })));
  const winner = results.find((x) => x.r.ok);
  if (!winner) {
    return {
      ok: false,
      message: "无法根据该 Key 自动识别厂商。请手动选择厂商，或填写 Base URL 与模型名（支持任意 OpenAI 兼容接口）。",
    };
  }
  const chatModels = winner.r.models.filter((id) => id && !NON_CHAT_MODEL.test(id));
  return {
    ok: true,
    provider: winner.p.id,
    providerLabel: winner.p.label,
    baseURL: winner.p.baseURL,
    models: chatModels.slice(0, 60),
    suggested: pickModel(winner.p, winner.r.models) ?? winner.p.defaultModel,
  };
}
