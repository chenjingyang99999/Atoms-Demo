import rawConfig from "../jotbuild.models.json";
import { NON_CHAT_MODEL, findProvider } from "./providers";
import { createLLMClient, listChatModels, resolveLLM, type ResolvedLLM } from "./llm-provider";

/**
 * 内置模型（站长提供 Key 与额度，用户免配置使用）
 *
 * 配置文件：仓库根目录 jotbuild.models.json（不含任何密钥，可提交到仓库）
 * - providers：厂商声明；apiKeyEnv 指向环境变量名（密钥只存环境变量），baseURL，autoDiscover 自动同步开关；
 * - builtinModels：显式内置模型清单（展示名 / 标签 / 说明 / 每日限额）；
 * - 自动同步：autoDiscover=true 的厂商会按 TTL 拉取 /models，新上线的模型自动补进内置列表，
 *   已下线的自动发现模型自动消失；显式声明的模型始终保留。
 * - 若没有任何配置的内置模型，则回退到旧的环境变量自动识别（LLM_API_KEY / DEEPSEEK_API_KEY）。
 */

interface ProviderConfig {
  label?: string;
  apiKeyEnv?: string | string[];
  baseURL?: string;
  autoDiscover?: boolean;
  include?: string;
  exclude?: string;
  /** 该厂商所有内置模型默认附加的请求体参数（如关闭思考模式） */
  extraBody?: Record<string, unknown>;
}

interface BuiltinEntryConfig {
  provider?: string;
  model: string;
  label?: string;
  badge?: string;
  description?: string;
  dailyLimit?: number;
  /** 附加到对话请求体的厂商参数（如 { thinking: { type: "disabled" } }） */
  extraBody?: Record<string, unknown>;
}

interface ModelsConfig {
  providers?: Record<string, ProviderConfig>;
  builtinModels?: BuiltinEntryConfig[];
  sync?: { ttlSeconds?: number };
}

const CONFIG = (rawConfig ?? {}) as ModelsConfig;
const TTL_MS = (() => {
  const s = Number(CONFIG.sync?.ttlSeconds);
  return (Number.isFinite(s) && s > 0 ? s : 600) * 1000;
})();
/** 手动刷新最小间隔，避免被高频刷 /models */
const REFRESH_GUARD_MS = 15_000;

export interface BuiltinModelPublic {
  /** 稳定 id：`${provider}:${model}`，前端选择内置模型时回传 */
  id: string;
  provider: string;
  providerLabel: string;
  /** 实际请求厂商接口时使用的模型名 */
  model: string;
  label: string;
  badge?: string;
  description?: string;
  /** 该模型每匿名用户每天的生成次数上限 */
  dailyLimit: number;
  source: "config" | "auto";
}

export interface BuiltinListResult {
  models: BuiltinModelPublic[];
  defaultId: string | null;
  syncedAt: number;
}

interface InternalEntry {
  apiKey: string;
  baseURL: string;
  maxTokens: number;
  extraBody?: Record<string, unknown>;
}

let internalMap = new Map<string, InternalEntry>();
let listCache: { at: number; data: BuiltinListResult } | null = null;
let listInflight: Promise<BuiltinListResult> | null = null;
const discovery = new Map<string, { at: number; ids: string[] | null }>();

function looksLikePlaceholder(key: string): boolean {
  const bare = key.replace(/^sk-/, "");
  return !bare || /^x{4,}/i.test(bare) || bare.includes("xxxxxxxx");
}

function envFirst(names: string[]): string {
  for (const n of names) {
    const v = (process.env[n] || "").trim();
    if (v && !looksLikePlaceholder(v)) return v;
  }
  return "";
}

function keyEnvNames(providerId: string, cfg?: ProviderConfig): string[] {
  const declared = cfg?.apiKeyEnv;
  if (Array.isArray(declared) && declared.length) return declared;
  if (typeof declared === "string" && declared.trim()) return [declared.trim()];
  const upper = providerId.toUpperCase().replace(/[^A-Z0-9]/g, "_");
  return ["LLM_API_KEY", `${upper}_API_KEY`];
}

function baseURLOf(providerId: string, cfg?: ProviderConfig): string {
  const raw = (cfg?.baseURL || findProvider(providerId)?.baseURL || "").trim();
  return raw.replace(/\/+$/, "");
}

function labelOf(providerId: string, cfg?: ProviderConfig): string {
  return cfg?.label || findProvider(providerId)?.label || providerId;
}

function envDailyLimit(): number {
  return Number(process.env.DAILY_LIMIT || 30) || 30;
}

function envMaxTokens(): number {
  return Number(process.env.MAX_TOKENS || 8192) || 8192;
}

/** 把模型 id 美化成展示名，如 deepseek-v4-pro → DeepSeek V4 Pro */
function prettify(providerName: string, model: string): string {
  let rest = model;
  const slash = rest.lastIndexOf("/");
  if (slash >= 0) rest = rest.slice(slash + 1);
  const prefix = providerName.toLowerCase().replace(/[^a-z0-9]/g, "");
  const m = rest.match(/^([a-z0-9]+)[-_](.+)$/i);
  if (m && prefix.startsWith(m[1].toLowerCase())) rest = m[2];
  const parts = rest
    .split(/[-_]+/)
    .filter(Boolean)
    .map((p) => {
      if (/^v\d/i.test(p)) return p.toUpperCase();
      if (/^(gpt|glm|ai|vl|llm|tts|o\d)$/i.test(p)) return p.toUpperCase();
      return p.charAt(0).toUpperCase() + p.slice(1);
    });
  return `${providerName} ${parts.join(" ")}`.trim();
}

function guessBadge(model: string): string | undefined {
  const s = model.toLowerCase();
  if (/(pro|max|reasoner|thinking|opus|ultra|sonnet)/.test(s)) return "Pro";
  if (/(flash|lite|mini|turbo|nano|haiku|instant)/.test(s)) return "Flash";
  return undefined;
}

/** 拉取某厂商的对话模型列表（带 TTL 缓存，失败也缓存避免每次请求都等超时） */
async function discoverProviderModels(
  providerId: string,
  baseURL: string,
  key: string,
  refresh: boolean,
): Promise<string[] | null> {
  const prev = discovery.get(providerId);
  if (prev && !refresh && Date.now() - prev.at < TTL_MS) return prev.ids;
  const ids = await listChatModels(providerId, baseURL, key);
  discovery.set(providerId, { at: Date.now(), ids });
  return ids;
}

async function buildBuiltinList(refresh: boolean): Promise<BuiltinListResult> {
  const models: BuiltinModelPublic[] = [];
  const internal = new Map<string, InternalEntry>();
  const seen = new Set<string>();
  const providerConfigs = CONFIG.providers ?? {};
  const defaultProvider = Object.keys(providerConfigs)[0] || "deepseek";

  const push = (entry: BuiltinModelPublic, meta: InternalEntry) => {
    if (seen.has(entry.id)) return;
    seen.add(entry.id);
    models.push(entry);
    internal.set(entry.id, meta);
  };

  // 1) 显式声明的内置模型（按配置顺序）
  for (const cfgEntry of CONFIG.builtinModels ?? []) {
    const providerId = (cfgEntry.provider || defaultProvider).trim();
    const pCfg = providerConfigs[providerId];
    const key = envFirst(keyEnvNames(providerId, pCfg));
    if (!key) continue;
    const baseURL = baseURLOf(providerId, pCfg);
    if (!baseURL) continue;
    const providerName = labelOf(providerId, pCfg);
    const model = cfgEntry.model.trim();
    if (!model) continue;
    const extraBody = { ...(pCfg?.extraBody ?? {}), ...(cfgEntry.extraBody ?? {}) };
    push(
      {
        id: `${providerId}:${model}`,
        provider: providerId,
        providerLabel: providerName,
        model,
        label: cfgEntry.label || prettify(providerName, model),
        badge: cfgEntry.badge || guessBadge(model),
        description: cfgEntry.description,
        dailyLimit: Number(cfgEntry.dailyLimit) > 0 ? Number(cfgEntry.dailyLimit) : envDailyLimit(),
        source: "config",
      },
      {
        apiKey: key,
        baseURL,
        maxTokens: envMaxTokens(),
        extraBody: Object.keys(extraBody).length ? extraBody : undefined,
      },
    );
  }

  // 2) 自动同步：拉取厂商 /models，把未声明的新模型补进内置列表
  await Promise.all(
    Object.entries(providerConfigs).map(async ([providerId, pCfg]) => {
      if (!pCfg?.autoDiscover) return;
      const key = envFirst(keyEnvNames(providerId, pCfg));
      if (!key) return;
      const baseURL = baseURLOf(providerId, pCfg);
      if (!baseURL) return;
      const ids = await discoverProviderModels(providerId, baseURL, key, refresh);
      if (!ids || !ids.length) return;
      const include = pCfg.include ? new RegExp(pCfg.include, "i") : null;
      const exclude = pCfg.exclude ? new RegExp(pCfg.exclude, "i") : null;
      const providerName = labelOf(providerId, pCfg);
      const providerExtra = pCfg?.extraBody ?? {};
      for (const id of ids) {
        if (NON_CHAT_MODEL.test(id)) continue;
        if (include && !include.test(id)) continue;
        if (exclude && exclude.test(id)) continue;
        push(
          {
            id: `${providerId}:${id}`,
            provider: providerId,
            providerLabel: providerName,
            model: id,
            label: prettify(providerName, id),
            badge: guessBadge(id),
            description: `自动同步自 ${providerName} 最新模型列表`,
            dailyLimit: envDailyLimit(),
            source: "auto",
          },
          {
            apiKey: key,
            baseURL,
            maxTokens: envMaxTokens(),
            extraBody: Object.keys(providerExtra).length ? providerExtra : undefined,
          },
        );
      }
    }),
  );

  // 3) 兜底：没有任何配置的内置模型时，回退到旧的环境变量自动识别（单个模型）
  if (!models.length) {
    const fallback = await resolveLLM();
    if (fallback.ok) {
      const llm = fallback.llm;
      push(
        {
          id: `${llm.provider}:${llm.model}`,
          provider: llm.provider,
          providerLabel: llm.providerLabel,
          model: llm.model,
          label: prettify(llm.providerLabel, llm.model),
          badge: guessBadge(llm.model),
          description: "自动识别自服务端环境变量",
          dailyLimit: envDailyLimit(),
          source: "auto",
        },
        { apiKey: llm.apiKey, baseURL: llm.baseURL, maxTokens: llm.maxTokens },
      );
    }
  }

  internalMap = internal;
  return { models, defaultId: models[0]?.id ?? null, syncedAt: Date.now() };
}

/** 获取当前可用的内置模型列表（自动同步厂商模型更新，带缓存） */
export async function getBuiltinModels(opts?: { refresh?: boolean }): Promise<BuiltinListResult> {
  const wantRefresh = !!opts?.refresh;
  if (listCache) {
    const age = Date.now() - listCache.at;
    // 缓存未过期，或刚刷新过（防刷）
    if ((!wantRefresh && age < TTL_MS) || (wantRefresh && age < REFRESH_GUARD_MS)) return listCache.data;
  }
  if (listInflight) return listInflight;
  listInflight = (async () => {
    try {
      const data = await buildBuiltinList(wantRefresh);
      listCache = { at: Date.now(), data };
      return data;
    } finally {
      listInflight = null;
    }
  })();
  return listInflight;
}

export type BuiltinResolution =
  | { ok: true; llm: ResolvedLLM; builtin: BuiltinModelPublic }
  | { ok: false; code: "NO_BUILTIN" | "MODEL_UNAVAILABLE"; message: string };

/** 解析本次生成要使用的内置模型（不传 modelId 时取列表第一个） */
export async function resolveBuiltinLLM(modelId?: string): Promise<BuiltinResolution> {
  const list = await getBuiltinModels();
  let target: BuiltinModelPublic | undefined;
  if (modelId) {
    target = list.models.find((m) => m.id === modelId);
    if (!target) {
      return {
        ok: false,
        code: "MODEL_UNAVAILABLE",
        message: "所选内置模型不存在或已下线，请刷新页面后在模型列表中重新选择。",
      };
    }
  } else {
    target = list.models[0];
    if (!target) {
      return {
        ok: false,
        code: "NO_BUILTIN",
        message:
          "当前没有可用的内置模型：请站长在 .env 配置 LLM_API_KEY（或对应厂商环境变量）并在 jotbuild.models.json 中声明内置模型；你也可以在「模型设置」中添加自己的自定义模型。",
      };
    }
  }
  const meta = internalMap.get(target.id);
  if (!meta) {
    return { ok: false, code: "NO_BUILTIN", message: "内置模型凭证不可用，请检查服务端环境变量配置。" };
  }
  return {
    ok: true,
    builtin: target,
    llm: {
      provider: target.provider,
      providerLabel: target.providerLabel,
      model: target.model,
      baseURL: meta.baseURL,
      apiKey: meta.apiKey,
      maxTokens: meta.maxTokens,
      extraBody: meta.extraBody,
      builtinLabel: target.label,
      client: createLLMClient(meta.apiKey, meta.baseURL),
    },
  };
}

/** 供 /api/models 返回给前端的结构（不含任何密钥） */
export async function publicBuiltinModels(opts?: { refresh?: boolean }): Promise<BuiltinListResult> {
  return getBuiltinModels(opts);
}
