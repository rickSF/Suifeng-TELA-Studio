// Suifeng TELA Studio. Keep the transport immutable until a full workspace reload.
import { invoke } from '@tauri-apps/api/core'

interface Session { endpoint: string; workspace: string; base: string }
export interface RemoteTask { id: string; cmd: string; status: string; created: number }
export const isNativeHost = () => typeof window !== 'undefined' &&
  ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
let active: Session | null = null
let enabled = false
export const canSwitch = () => enabled
export const isCloud = () => !!active
export const computeBase = () => active?.base ?? ''
export const cloudAddress = () => active?.endpoint ?? ''
export const studioKey = (key: string) => active ? `instance:${active.workspace}:${key}` : key

async function control<T>(action: string, args: Record<string, unknown> = {}): Promise<T> {
  const payload = { ...args, key: active?.base.split('/').pop() }
  if (isNativeHost()) return invoke<T>('compute_control', { action, payload })
  const response = await fetch('/api/local-compute', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, payload })
  })
  if (!response.headers.get('Content-Type')?.includes('application/json')) throw new Error('客户端服务不可用')
  const value = await response.json()
  if (!response.ok) throw new Error(value.error || '切换失败')
  return value as T
}
export async function initCompute() {
  if (!isNativeHost() && location.hostname !== '127.0.0.1') return
  try {
    active = await control<Session | null>('status')
    enabled = true
  } catch (error) {
    if (isNativeHost()) throw error
  }
}
export function reloadStudio(projectId?: string) {
  const route = projectId ? `/projects/${encodeURIComponent(projectId)}` : '/projects'
  history.replaceState(null, '', isNativeHost() ? '#' + route : route)
  location.reload()
}
export async function switchCompute(endpoint?: string, password?: string, projectId?: string) {
  const next = await control<{ endpoint?: string; projectId?: string } | null>(endpoint ? 'connect' : 'disconnect', { endpoint, password, projectId })
  if (next?.endpoint) {
    try { localStorage.setItem('studio:last-endpoint', next.endpoint) } catch { /* optional */ }
  }
  reloadStudio(next?.projectId)
}
export const pullRecord = (id: string) => control<{ path: string; existing: boolean }>('pull', { id })
export async function checkInstance(): Promise<RemoteTask[]> {
  const r = await fetch(computeBase() + '/api/compute/info', { cache: 'no-store', signal: AbortSignal.timeout(7500) })
  if (!r.ok) throw new Error('实例暂时无法访问')
  const info = await r.json()
  if (!info.authenticated) throw new Error('访问已过期，请重新连接')
  return info.recent ?? []
}
export function serviceFetch(path: string, init: RequestInit = {}) {
  if (!active) return fetch(path, init)
  return fetch(active.base + path, { ...init, credentials: 'omit', referrerPolicy: 'no-referrer' })
}
