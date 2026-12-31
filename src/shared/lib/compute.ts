// Suifeng TELA Studio. Keep the transport immutable until a full workspace reload.
import { invoke } from '@tauri-apps/api/core'

interface Session { endpoint: string; workspace: string; base: string; provider?: 'chenyu' }
export const managedChenyu = () => active?.provider === 'chenyu'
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
export async function switchCompute(endpoint?: string, password?: string, projectId?: string, provider = 'xgc') {
  const next = await control<{ endpoint?: string; projectId?: string } | null>(endpoint ? 'connect' : 'disconnect', { endpoint, password, projectId })
  if (next?.endpoint) {
    try {
      const key = provider === 'xgc' ? 'studio:last-endpoint' : 'studio:last-endpoint:' + provider
      if (next.endpoint.startsWith('https://') || provider === 'xgc') localStorage.setItem(key, next.endpoint)
      else localStorage.removeItem(key)
      sessionStorage.setItem('studio:provider', provider)
    } catch { /* optional */ }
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

export type ChenYuChoice =
  | { kind: 'waiting'; choice: string }
  | { kind: 'connected'; projectId?: string }
  | { kind: 'choose'; options: { label: string; choice: string }[] }
  | { kind: 'quote'; ticket: string; tag: string; gpu: string; gpuHour: number; podHour: number; title: string; release: string; build: string }
  | { kind: 'noCard'; attempts: number }

export async function connectChenYu(choice?: string, projectId?: string, ticket?: string, version = 'auto') {
  if (!isXgcClient()) throw new Error('请在 Windows 桌面端操作。')
  return invoke<ChenYuChoice>('chenyu_control', { action: ticket ? 'deploy' : 'connect',
    payload: { key: active?.base.split('/').pop(), choice, projectId, ticket, version } })
}

// Only resume the last explicitly paired kit. The native action never starts an instance or copies a project.
export async function resumeChenYu() {
  if (!isXgcClient() || active || !enabled) return false
  const reply = await invoke<ChenYuChoice | null>('chenyu_control', { action: 'resume', payload: {} })
  return reply?.kind === 'connected'
}

// Settings can explicitly request a connection.
export function requestConnection(provider: 'chenyu' | 'xgc') {
  window.dispatchEvent(new CustomEvent('studio-connect', { detail: { provider, connect: true } }))
}

export const isXgcClient = () => isNativeHost() && /Windows/i.test(navigator.userAgent)
export type XgcChoice =
  | { kind: 'connected'; projectId?: string }
  | { kind: 'released' }
  | { kind: 'choose'; options: {label:string; choice:string}[] }
  | { kind: 'quote'; subject: string; ticket:string; build:string; release:string; image:string; gpu:string; gpuCount:number; diskExpandGb:number; hour:number|null; retainHour:number|null; imageHour:number|null }
  | { kind: 'noCard'; attempts: number }
export async function connectRunningXgc(version: string, choice?: string, projectId?: string) {
  const result = await xgcControl<XgcChoice>('connect', { existingOnly: true, version, choice, projectId })
  if (result.kind !== 'choose' && result.kind !== 'connected') {
    throw new Error('未能确认已开机实例，请返回重新选择。')
  }
  return result
}
export async function xgcControl<T>(
  action: 'status' | 'save' | 'clear' | 'connect' | 'release',
  params: Record<string, unknown> = {}
): Promise<T> {
  if (!isXgcClient()) throw new Error('请在 Windows 桌面端操作。')
  return invoke<T>('xgc_control', {
    action, payload: { ...params, key: active?.base.split('/').pop() }
  })
}
