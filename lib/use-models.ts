"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import {
  buildModelPayload,
  loadProviders,
  loadSelectedKey,
  resolveSelection,
  saveSelectedKey,
  type BuiltinModel,
  type ModelPayload,
  type ModelsApiResponse,
  type ResolvedSelection,
  type UserProviderConfig,
} from "./model-config"

export interface ModelsManager {
  builtins: BuiltinModel[]
  providers: UserProviderConfig[]
  selection: ResolvedSelection
  payload: ModelPayload | undefined
  syncedAt: number | null
  loading: boolean
  refreshing: boolean
  select: (key: string) => void
  refreshBuiltins: (force?: boolean) => Promise<{ ok: boolean; count?: number; message?: string }>
  reloadProviders: () => void
}

/**
 * 统一管理「内置模型 + 用户自定义模型」：
 * - 内置模型来自 /api/models（服务端配置与自动同步，前端只读展示）；
 * - 自定义模型来自浏览器本地存储（见 lib/model-config.ts）；
 * - 自动计算当前选择与随请求发送的 payload（内置只传 id，自定义才带 Key）。
 */
export function useModels(): ModelsManager {
  const [builtins, setBuiltins] = useState<BuiltinModel[]>([])
  const [syncedAt, setSyncedAt] = useState<number | null>(null)
  const [providers, setProvidersState] = useState<UserProviderConfig[]>([])
  const [selectedKey, setSelectedKey] = useState("")
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)

  const refreshBuiltins = useCallback(async (force = false) => {
    if (force) setRefreshing(true)
    try {
      const res = await fetch(`/api/models${force ? "?refresh=1" : ""}`)
      const data = (await res.json().catch(() => ({}))) as Partial<ModelsApiResponse>
      if (!res.ok) return { ok: false, message: "获取内置模型列表失败，请稍后重试" }
      const list = Array.isArray(data.models) ? data.models : []
      setBuiltins(list)
      setSyncedAt(typeof data.syncedAt === "number" ? data.syncedAt : Date.now())
      return { ok: true, count: list.length }
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : "网络错误" }
    } finally {
      if (force) setRefreshing(false)
    }
  }, [])

  const reloadProviders = useCallback(() => {
    setProvidersState(loadProviders())
  }, [])

  useEffect(() => {
    reloadProviders()
    setSelectedKey(loadSelectedKey())
    refreshBuiltins(false).finally(() => setLoading(false))
  }, [reloadProviders, refreshBuiltins])

  const selection = useMemo(
    () => resolveSelection(selectedKey, builtins, providers),
    [selectedKey, builtins, providers],
  )

  const payload = useMemo(() => buildModelPayload(selection), [selection])

  const select = useCallback((key: string) => {
    saveSelectedKey(key)
    setSelectedKey(key)
  }, [])

  return {
    builtins,
    providers,
    selection,
    payload,
    syncedAt,
    loading,
    refreshing,
    select,
    refreshBuiltins,
    reloadProviders,
  }
}
