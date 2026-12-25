import { providerLabel } from "./providers";

/**
 * 客户端模型配置（BYOK，按「服务商凭证」管理，可一个 Key 下挂多个模型）。
 *
 * 安全约定：
 * - API Key 只保存在用户自己的浏览器（localStorage / sessionStorage），不上传保存到服务端数据库；
 * - 仅在选择该模型生成 / 改稿 / 自动修复时，随 HTTPS 请求临时传给服务端，服务端只在本次请求内存中使用；
 * - 服务端不会把 Key 写入消息、版本、日志或任何响应；
 * - 生成产物运行在无 same-origin 权限的 sandbox iframe 中，读不到主页面的本地存储。
 */

const LOCAL_KEY = "jotbuild-llm-providers";
const SESSION_KEY = "jotbuild-llm-providers-session";
const SELECTED_KEY = "jotbuild-selected-model";
/** v1 旧结构（每个模型一条记录），读取时自动迁移到 v2 */
const LEGACY_V1_KEY = "jotbuild-models";

/** 服务端 /api/models 返回的内置模型（前端只读展示，不含任何 Key） */
export interface BuiltinModel {
  id: string;
  provider: string;
  providerLabel: string;
  model: string;
  label: string;
  badge?: string;
  description?: string;
  dailyLimit: number;
  source: "config" | "auto";
}

export interface ModelsApiResponse {
  models: BuiltinModel[];
  defaultId: string | null;
  syncedAt: number;
}

/** 用户服务商下的一个模型 */
export interface UserModelEntry {
  id: string;
  model: string;
  enabled: boolean;
}

/** 用户添加的一个服务商凭证（一个 Key 可勾选多个模型） */
export interface UserProviderConfig {
  id: string;
  name: string;
  provider: string;
  baseURL?: string;
  apiKey: string;
  models: UserModelEntry[];
  /** true=保存在 localStorage；false=仅本次会话（sessionStorage，关闭标签页即清除） */
  persisted: boolean;
  createdAt: number;
}

/** 随请求发送给服务端的模型选择 */
export type ModelPayload =
  | { type: "builtin"; id: string }
  | { type: "custom"; provider: string; baseURL?: string; model: string; apiKey: string };

export type ResolvedSelection =
  | { kind: "builtin"; key: string; builtin: BuiltinModel }
  | { kind: "user"; key: string; provider: UserProviderConfig; entry: UserModelEntry }
  | null;

export const builtinKey = (id: string) => `builtin:${id}`;
export const userKey = (providerId: string, entryId: string) => `user:${providerId}:${entryId}`;

function hasWindow(): boolean {
  return typeof window !== "undefined";
}

function newId(): string {
  return hasWindow() && typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `m-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function readRaw(storage: "local" | "session"): UserProviderConfig[] {
  if (!hasWindow()) return [];
  try {
    const raw = storage === "local" ? localStorage.getItem(LOCAL_KEY) : sessionStorage.getItem(SESSION_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((x): x is UserProviderConfig => !!x && typeof x === "object")
      .map((x) => ({
        id: String(x.id || ""),
        name: String(x.name || ""),
        provider: String(x.provider || "compatible"),
        baseURL: x.baseURL ? String(x.baseURL) : undefined,
        apiKey: String(x.apiKey || ""),
        models: Array.isArray(x.models)
          ? x.models
              .filter((m): m is UserModelEntry => !!m && typeof m === "object")
              .map((m) => ({ id: String(m.id || newId()), model: String(m.model || ""), enabled: m.enabled !== false }))
              .filter((m) => m.model)
          : [],
        persisted: storage === "local",
        createdAt: Number(x.createdAt || Date.now()),
      }))
      .filter((x) => x.id && x.apiKey && x.models.length > 0);
  } catch {
    return [];
  }
}

function writeRaw(storage: "local" | "session", list: UserProviderConfig[]) {
  if (!hasWindow()) return;
  try {
    const clean = list.map(({ persisted: _p, ...rest }) => rest);
    if (storage === "local") localStorage.setItem(LOCAL_KEY, JSON.stringify(clean));
    else sessionStorage.setItem(SESSION_KEY, JSON.stringify(clean));
  } catch {
    /* 隐私模式 / 存储已满时忽略 */
  }
}

/** 把 v1（每个模型一条记录）迁移成 v2（按相同凭证聚合为服务商 + 多模型） */
function migrateLegacyV1() {
  if (!hasWindow()) return;
  try {
    const rawLocal = localStorage.getItem(LEGACY_V1_KEY);
    const rawSession = sessionStorage.getItem(LEGACY_V1_KEY);
    const migrate = (raw: string | null, storage: "local" | "session") => {
      if (!raw) return;
      const arr = JSON.parse(raw) as unknown;
      if (!Array.isArray(arr)) return;
      const groups = new Map<string, UserProviderConfig>();
      for (const item of arr) {
        if (!item || typeof item !== "object") continue;
        const o = item as Record<string, unknown>;
        const apiKey = String(o.apiKey || "");
        const model = String(o.model || "");
        if (!apiKey || !model) continue;
        const provider = String(o.provider || "compatible");
        const baseURL = o.baseURL ? String(o.baseURL) : undefined;
        const gk = `${provider}|${baseURL || ""}|${apiKey}`;
        let g = groups.get(gk);
        if (!g) {
          g = {
            id: newId(),
            name: String(o.label || `${providerLabel(provider)} 自定义`),
            provider,
            baseURL,
            apiKey,
            models: [],
            persisted: storage === "local",
            createdAt: Number(o.createdAt || Date.now()),
          };
          groups.set(gk, g);
        }
        if (!g.models.some((m) => m.model === model)) {
          g.models.push({ id: newId(), model, enabled: true });
        }
      }
      const migrated = [...groups.values()];
      if (migrated.length) {
        const existing = readRaw(storage).filter((p) => !migrated.some((m) => m.apiKey === p.apiKey && m.provider === p.provider));
        writeRaw(storage, [...existing, ...migrated]);
      }
      if (storage === "local") localStorage.removeItem(LEGACY_V1_KEY);
      else sessionStorage.removeItem(LEGACY_V1_KEY);
    };
    migrate(rawLocal, "local");
    migrate(rawSession, "session");
  } catch {
    /* 迁移失败不影响使用 */
  }
}

/** 读取全部用户服务商配置：持久保存的 + 仅本次会话的 */
export function loadProviders(): UserProviderConfig[] {
  migrateLegacyV1();
  const local = readRaw("local");
  const session = readRaw("session").filter((s) => !local.some((l) => l.id === s.id));
  return [...local, ...session];
}

export interface SaveProviderInput {
  id?: string;
  name?: string;
  provider: string;
  baseURL?: string;
  apiKey: string;
  models: { id?: string; model: string; enabled?: boolean }[];
}

function defaultProviderName(provider: string, baseURL?: string): string {
  if (provider === "compatible" && baseURL) {
    try {
      return new URL(baseURL).host;
    } catch {
      /* ignore */
    }
  }
  return providerLabel(provider);
}

/** 新增或更新一个服务商凭证（更新时会保留原 id 与存储位置） */
export function saveProvider(input: SaveProviderInput, persist: boolean): UserProviderConfig {
  const id = input.id || newId();
  const all = loadProviders();
  const prev = all.find((p) => p.id === id);
  const existingIds = new Set<string>();
  const models: UserModelEntry[] = [];
  for (const m of input.models) {
    const model = m.model.trim();
    if (!model) continue;
    const kept = m.id || (prev?.models.find((x) => x.model === model)?.id ?? newId());
    if (existingIds.has(kept)) continue;
    existingIds.add(kept);
    models.push({ id: kept, model, enabled: m.enabled !== false });
  }
  const cfg: UserProviderConfig = {
    id,
    name: (input.name || "").trim() || prev?.name || defaultProviderName(input.provider, input.baseURL),
    provider: input.provider || "compatible",
    baseURL: input.baseURL?.trim() || undefined,
    apiKey: input.apiKey.trim(),
    models,
    persisted: persist,
    createdAt: prev?.createdAt || Date.now(),
  };
  // 先从两个存储桶移除旧记录，再写入目标桶
  writeRaw("local", readRaw("local").filter((p) => p.id !== id));
  writeRaw("session", readRaw("session").filter((p) => p.id !== id));
  if (persist) writeRaw("local", [...readRaw("local"), cfg]);
  else writeRaw("session", [...readRaw("session"), cfg]);
  return cfg;
}

function locate(id: string): { cfg: UserProviderConfig; persist: boolean } | null {
  const local = readRaw("local").find((p) => p.id === id);
  if (local) return { cfg: local, persist: true };
  const session = readRaw("session").find((p) => p.id === id);
  if (session) return { cfg: session, persist: false };
  return null;
}

/** 修改已有服务商（保留其保存位置：localStorage / sessionStorage） */
export function updateProvider(
  id: string,
  patch: Partial<Pick<UserProviderConfig, "name" | "provider" | "baseURL" | "apiKey" | "models">>,
): UserProviderConfig | null {
  const found = locate(id);
  if (!found) return null;
  const next: UserProviderConfig = { ...found.cfg, ...patch, id, persisted: found.persist };
  const bucket = found.persist ? "local" : "session";
  writeRaw(
    bucket,
    readRaw(bucket).map((p) => (p.id === id ? next : p)),
  );
  return next;
}

export function removeProvider(id: string) {
  writeRaw("local", readRaw("local").filter((p) => p.id !== id));
  writeRaw("session", readRaw("session").filter((p) => p.id !== id));
  if (loadSelectedKey().startsWith(`user:${id}:`)) saveSelectedKey("");
}

export function clearProviders() {
  writeRaw("local", []);
  writeRaw("session", []);
  saveSelectedKey("");
}

/** 切换某服务商下单个模型的启用状态 */
export function setEntryEnabled(providerId: string, entryId: string, enabled: boolean): UserProviderConfig | null {
  const found = locate(providerId);
  if (!found) return null;
  return updateProvider(providerId, {
    models: found.cfg.models.map((m) => (m.id === entryId ? { ...m, enabled } : m)),
  });
}

/** 把新发现的模型合并进已有服务商（新增的默认不启用，交给用户勾选） */
export function mergeProviderModels(providerId: string, modelIds: string[]): { cfg: UserProviderConfig | null; added: string[] } {
  const found = locate(providerId);
  if (!found) return { cfg: null, added: [] };
  const added: string[] = [];
  const models = [...found.cfg.models];
  for (const raw of modelIds) {
    const model = raw.trim();
    if (!model || models.some((m) => m.model === model)) continue;
    models.push({ id: newId(), model, enabled: false });
    added.push(model);
  }
  const cfg = added.length ? updateProvider(providerId, { models }) : found.cfg;
  return { cfg, added };
}

export function loadSelectedKey(): string {
  if (!hasWindow()) return "";
  try {
    const v = localStorage.getItem(SELECTED_KEY) || "";
    // 旧版值（__default__ / 裸 uuid）一律视为未选择，走默认回退
    return v.startsWith("builtin:") || v.startsWith("user:") ? v : "";
  } catch {
    return "";
  }
}

export function saveSelectedKey(key: string) {
  if (!hasWindow()) return;
  try {
    localStorage.setItem(SELECTED_KEY, key);
  } catch {
    /* 忽略 */
  }
}

/** 解析当前选择；若选中的模型已失效，则回退到第一个内置模型，其次第一个自定义模型 */
export function resolveSelection(
  selectedKey: string,
  builtins: BuiltinModel[],
  providers: UserProviderConfig[],
): ResolvedSelection {
  if (selectedKey.startsWith("builtin:")) {
    const id = selectedKey.slice("builtin:".length);
    const hit = builtins.find((b) => b.id === id);
    if (hit) return { kind: "builtin", key: builtinKey(hit.id), builtin: hit };
  } else if (selectedKey.startsWith("user:")) {
    const rest = selectedKey.slice("user:".length);
    const sep = rest.indexOf(":");
    if (sep > 0) {
      const providerId = rest.slice(0, sep);
      const entryId = rest.slice(sep + 1);
      const provider = providers.find((p) => p.id === providerId);
      const entry = provider?.models.find((m) => m.id === entryId && m.enabled);
      if (provider && entry) return { kind: "user", key: userKey(provider.id, entry.id), provider, entry };
    }
  }
  const firstBuiltin = builtins[0];
  if (firstBuiltin) return { kind: "builtin", key: builtinKey(firstBuiltin.id), builtin: firstBuiltin };
  for (const p of providers) {
    const entry = p.models.find((m) => m.enabled);
    if (entry) return { kind: "user", key: userKey(p.id, entry.id), provider: p, entry };
  }
  return null;
}

/** 把当前选择转成要随请求发送的 payload；无可用模型时返回 undefined */
export function buildModelPayload(sel: ResolvedSelection): ModelPayload | undefined {
  if (!sel) return undefined;
  if (sel.kind === "builtin") return { type: "builtin", id: sel.builtin.id };
  return {
    type: "custom",
    provider: sel.provider.provider,
    baseURL: sel.provider.baseURL,
    model: sel.entry.model,
    apiKey: sel.provider.apiKey,
  };
}

/** 打码展示 Key：只保留前缀与末 4 位 */
export function maskKey(key: string): string {
  if (!key) return "";
  if (key.length <= 8) return "••••";
  const head = key.slice(0, 3);
  const tail = key.slice(-4);
  return `${head}••••••${tail}`;
}

/** 模型选择器的展示信息 */
export function describeSelection(sel: ResolvedSelection): { title: string; subtitle: string; badge?: string } | null {
  if (!sel) return null;
  if (sel.kind === "builtin") {
    return {
      title: `${sel.builtin.label}`,
      subtitle: `内置 · ${sel.builtin.providerLabel} / ${sel.builtin.model}`,
      badge: sel.builtin.badge || "内置",
    };
  }
  return {
    title: sel.entry.model,
    subtitle: `自定义 · ${sel.provider.name || providerLabel(sel.provider.provider)}`,
    badge: "自定义",
  };
}
