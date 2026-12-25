import { resolveBuiltinLLM, type BuiltinModelPublic } from "./builtin-models";
import { resolveCustomLLM, type ResolvedLLM } from "./llm-provider";

/**
 * 统一的「本次请求用哪个模型」解析（/api/generate 与 /api/fix 共用）：
 * - model.type === "custom"：用户自配模型，Key 随请求临时传入，不落库；
 * - model.type === "builtin"：内置模型，只传 id，Key 在服务端；
 * - 不传或为空：默认取第一个内置模型；
 * - 兼容旧版 llm 字段（上一版前端传的自定义模型凭证）。
 */

export interface ModelSelectionInput {
  type?: string;
  id?: string;
  provider?: string;
  baseURL?: string;
  model?: string;
  apiKey?: string;
}

export interface ModelRequestBody {
  model?: ModelSelectionInput;
  llm?: { provider?: string; baseURL?: string; model?: string; apiKey?: string };
}

export type SelectedLLM =
  | { ok: true; llm: ResolvedLLM; builtin: BuiltinModelPublic | null }
  | { ok: false; code: "BAD_CONFIG" | "NO_BUILTIN" | "MODEL_UNAVAILABLE"; message: string };

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

export async function resolveSelectedLLM(body: ModelRequestBody): Promise<SelectedLLM> {
  const sel = body.model && typeof body.model === "object" ? body.model : null;

  // 1) 新版自定义模型选择
  if (sel?.type === "custom") {
    const apiKey = (str(sel.apiKey) || "").trim();
    if (!apiKey) {
      return { ok: false, code: "BAD_CONFIG", message: "所选自定义模型缺少 API Key，请打开「模型设置」重新填写。" };
    }
    const r = resolveCustomLLM({
      apiKey,
      provider: str(sel.provider),
      baseURL: str(sel.baseURL),
      model: str(sel.model),
    });
    if (!r.ok) return { ok: false, code: "BAD_CONFIG", message: r.message };
    return { ok: true, llm: r.llm, builtin: null };
  }

  // 2) 兼容旧版 { llm: { ... } } 自定义模型凭证
  if (body.llm && typeof body.llm === "object" && typeof body.llm.apiKey === "string" && body.llm.apiKey.trim()) {
    const r = resolveCustomLLM({
      apiKey: body.llm.apiKey,
      provider: str(body.llm.provider),
      baseURL: str(body.llm.baseURL),
      model: str(body.llm.model),
    });
    if (!r.ok) return { ok: false, code: "BAD_CONFIG", message: r.message };
    return { ok: true, llm: r.llm, builtin: null };
  }

  // 3) 内置模型（指定 id 或默认第一个）
  const wantId = sel?.type === "builtin" ? str(sel.id) : undefined;
  const r = await resolveBuiltinLLM(wantId);
  if (!r.ok) {
    return { ok: false, code: r.code === "MODEL_UNAVAILABLE" ? "MODEL_UNAVAILABLE" : "NO_BUILTIN", message: r.message };
  }
  return { ok: true, llm: r.llm, builtin: r.builtin };
}
