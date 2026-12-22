export interface Project {
  id: string
  uid: string
  title: string
  html: string
  shareId: string | null
  createdAt: number
  updatedAt: number
}

export interface ChatMessage {
  id: number
  projectId: string
  role: "user" | "assistant" | "error"
  content: string
  /** JSON 字符串：agent 步骤、token 用量等 */
  meta: string | null
  createdAt: number
}

export interface Version {
  id: number
  projectId: string
  html: string
  label: string
  createdAt: number
}

/** 一次生成流程中的单个 Agent 步骤（用于时间线可视化） */
export interface AgentStep {
  key: string
  name: string
  status: "running" | "done" | "failed" | "skipped"
  detail?: string
  ms?: number
  tokens?: number
}

/** /api/generate NDJSON 流事件 */
export type StreamEvent =
  | { type: "step"; step: AgentStep }
  | { type: "notice"; message: string }
  | {
      type: "result"
      html: string
      title: string
      projectId: string
      steps: AgentStep[]
      tokens: number
      messageId: number
    }
  | { type: "error"; message: string; code?: "NO_KEY" | "RATE_LIMITED" | "LLM_ERROR" | "BAD_REQUEST" }
