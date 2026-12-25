import { providerLabel } from "./providers";

/**
 * 用户自配模型（BYOK）的浏览器本地存储。
 *
 * 安全约定：
 * - API Key 只保存在用户自己的浏览器（localStorage / sessionStorage），不上传保存到服务端数据库；
 * - 仅在选择该模型生成 / 改稿 / 自动修复时，随 HTTPS 请求临时传给服务端，服务端只在本次请求内存中使用；
 * - 服务端不会把 Key 写入消息、版本、日志或任何响应；
 * - 生成产物运行在无 same-origin 权限的 sandbox iframe 中，读不到主页面的本地存储。
 */

export const DEFAULT_MODEL_ID = "__default__";

const STORE_KEY = "jotbuild-models";
const SESSION_KEY = "jotbuild-models-session";
const SELECTED_KEY = "jotbuild-selected-model";

export interface UserModelConfig {
  id: string;
  /** 显示名称（下拉框里展示） */
  label: string;
  /** 厂商 id（见 lib/providers.ts），自定义中转为 compatible */
  provider: string;
  /** 可选，自定义 Base URL（OpenAI 兼容接口） */
  baseURL?: string;
  model: string;
  apiKey: string;
  /** true=保存在 localStorage；false=仅本次会话（sessionStorage，关闭标签页即清除） */
  persisted: boolean;
  createdAt: number;
}

/** 随请求发送给服务端的最小凭证集 */
export interface LLMPayload {
  provider: string;
  baseURL?: string;
  model: string;
  apiKey: string;
}

function hasWindow(): boolean {
  return typeof window !== "undefined";
}

function readList(storage: "local" | "session"): UserModelConfig[] {
  if (!hasWindow()) return [];
  try {
    const raw = storage === "local" ? localStorage.getItem(STORE_KEY) : sessionStorage.getItem(SESSION_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((x): x is UserModelConfig => !!x && typeof x === "object")
      .map((x) => ({
        id: String(x.id || ""),
        label: String(x.label || ""),
        provider: String(x.provider || "compatible"),
        baseURL: x.baseURL ? String(x.baseURL) : undefined,
        model: String(x.model || ""),
        apiKey: String(x.apiKey || ""),
        persisted: storage === "local",
        createdAt: Number(x.createdAt || Date.now()),
      }))
      .filter((x) => x.id && x.apiKey && x.model);
  } catch {
    return [];
  }
}

function writeList(storage: "local" | "session", list: UserModelConfig[]) {
  if (!hasWindow()) return;
  try {
    const clean = list.map(({ persisted: _persisted, ...rest }) => rest);
    const key = storage === "local" ? STORE_KEY : SESSION_KEY;
    if (storage === "local") localStorage.setItem(key, JSON.stringify(clean));
    else sessionStorage.setItem(key, JSON.stringify(clean));
  } catch {
    /* 隐私模式/存储已满时忽略 */
  }
}

/** 读取全部用户自配模型：持久保存的 + 仅本次会话的 */
export function loadModels(): UserModelConfig[] {
  const local = readList("local");
  const session = readList("session").filter((s) => !local.some((l) => l.id === s.id));
  return [...local, ...session];
}

export function getModel(id: string): UserModelConfig | undefined {
  return loadModels().find((m) => m.id === id);
}

/** 新增或更新一个模型；persist=false 时只放 sessionStorage（关闭标签页清除 Key） */
export function upsertModel(input: Omit<UserModelConfig, "id" | "createdAt" | "persisted"> & { id?: string }, persist: boolean): UserModelConfig {
  const id = input.id || (hasWindow() && crypto.randomUUID ? crypto.randomUUID() : `m-${Date.now()}`);
  const cfg: UserModelConfig = {
    ...input,
    label: input.label.trim() || defaultModelLabel(input.provider, input.model),
    provider: input.provider || "compatible",
    baseURL: input.baseURL?.trim() || undefined,
    model: input.model.trim(),
    apiKey: input.apiKey.trim(),
    id,
    createdAt: Date.now(),
    persisted: persist,
  };
  const local = readList("local").filter((m) => m.id !== id);
  const session = readList("session").filter((m) => m.id !== id);
  if (persist) writeList("local", [...local, cfg]);
  else writeList("session", [...session, cfg]);
  return cfg;
}

export function removeModel(id: string) {
  writeList("local", readList("local").filter((m) => m.id !== id));
  writeList("session", readList("session").filter((m) => m.id !== id));
  if (getSelectedModelId() === id) setSelectedModelId(DEFAULT_MODEL_ID);
}

export function clearModels() {
  writeList("local", []);
  writeList("session", []);
  setSelectedModelId(DEFAULT_MODEL_ID);
}

export function getSelectedModelId(): string {
  if (!hasWindow()) return DEFAULT_MODEL_ID;
  try {
    return localStorage.getItem(SELECTED_KEY) || DEFAULT_MODEL_ID;
  } catch {
    return DEFAULT_MODEL_ID;
  }
}

export function setSelectedModelId(id: string) {
  if (!hasWindow()) return;
  try {
    localStorage.setItem(SELECTED_KEY, id);
  } catch {
    /* 忽略 */
  }
}

/** 当前生效的选择：若选中的模型被删除/失效，自动回退到站点默认模型 */
export function getActiveSelection(): { type: "default" } | { type: "user"; config: UserModelConfig } {
  const id = getSelectedModelId();
  if (id === DEFAULT_MODEL_ID) return { type: "default" };
  const hit = getModel(id);
  return hit ? { type: "user", config: hit } : { type: "default" };
}

/** 生成请求要携带的自定义模型凭证；使用站点默认模型时返回 undefined（请求里不带任何 Key） */
export function activeLLMPayload(): LLMPayload | undefined {
  const sel = getActiveSelection();
  if (sel.type !== "user") return undefined;
  const c = sel.config;
  return { provider: c.provider, baseURL: c.baseURL, model: c.model, apiKey: c.apiKey };
}

export function defaultModelLabel(provider: string, model: string): string {
  const p = providerLabel(provider);
  return model ? `${p} · ${model}` : p;
}

/** 打码展示 Key：只保留前缀与末 4 位 */
export function maskKey(key: string): string {
  if (!key) return "";
  if (key.length <= 8) return "••••";
  const head = key.slice(0, 3);
  const tail = key.slice(-4);
  return `${head}••••••${tail}`;
}
