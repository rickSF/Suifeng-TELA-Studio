import { useEffect, useState, useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { ChevronDown, Layers3, RefreshCw } from 'lucide-react'
import { isXgcClient } from '@/shared/lib/compute'

type Platform = 'xgc' | 'chenyu'
type Build = {
  provider: Platform
  id: string
  release: string
  channel: 'stable' | 'history' | 'preview'
  image: string
  podTag: string
  enabled: boolean
  recommended: boolean
  compatible: boolean
}
type Snapshot = {
  source: 'online' | 'cache' | 'file' | 'builtin'
  serial: number
  entries: Build[]
  notice: string
}
const sources = { online: '已在线核验', cache: '本机缓存', file: '本机签名清单', builtin: '内置配置' }
const channels = { stable: '稳定版', history: '历史版', preview: '体验版' }
const storeKey = (provider: Platform) => 'studio:cloud-version:' + provider
const listeners = new Set<() => void>()
function listen(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
function emit() { listeners.forEach(fn => fn()) }
let current: Snapshot | undefined
let pending: Promise<void> | undefined
let refreshing = false
let error = ''
const snapshot = () => current
export function selectedVersion(provider: Platform) {
  try { return localStorage.getItem(storeKey(provider)) ?? 'auto' }
  catch { return 'unreadable-preference' }
}
export function loadCatalog(refresh = false): Promise<void> {
  if (!isXgcClient()) return Promise.resolve()
  if (pending) return refresh && !refreshing ? pending.then(() => loadCatalog(true)) : pending
  refreshing = refresh
  error = ''
  pending = invoke<Snapshot>('cloud_catalog', { refresh }).then(result => {
    if (!Array.isArray(result?.entries)) throw Error('无法读取云端版本清单。')
    current = result
  }).catch(e => {
    error = String(e).replace(/^Error:\s*/, '')
    current = undefined
  }).finally(() => { pending = undefined; emit() })
  emit()
  return pending
}
const state = () => [current?.serial, current?.source, error, Boolean(pending)].join('|')

export function CloudCatalog({ provider, busy = false }: { provider: Platform; busy?: boolean }) {
  const catalog = useSyncExternalStore(listen, snapshot)
  useSyncExternalStore(listen, state)
  const pin = useSyncExternalStore(listen, () => selectedVersion(provider))
  const [expanded, toggle] = useState(false)
  const [problem, setProblem] = useState('')
  useEffect(() => {
    toggle(false)
    setProblem('')
    if (isXgcClient() && !pending) void loadCatalog(!current)
  }, [provider])
  const rows = (catalog?.entries ?? []).filter(item => item.provider === provider)
  const available = rows.filter(item => item.enabled && item.compatible)
  const item = available.find(b => pin === 'auto' ? b.recommended && b.channel === 'stable' : b.id === pin)
  const lost = pin !== 'auto' && !item
  const message = error || catalog?.notice
  const select = (value: string) => {
    try {
      localStorage.setItem(storeKey(provider), value)
      setProblem('')
      emit()
    } catch { setProblem('无法保存版本选择，请检查本机存储。') }
  }
  return <section aria-label="云端版本" className="rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)] p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2 text-sm font-semibold">
        <Layers3 className="size-4 shrink-0 text-[var(--studio-accent)]" />
        <span className="break-all">{item ? (provider === 'xgc' ? 'V13 整合包 · 云端 ' : '') + item.release + ' · ' + channels[item.channel] :
          !catalog && !error ? '正在读取云端版本…' : lost ? '指定版本不可用' : '仅连接已有实例'}</span>
      </div>
      <button type="button" disabled={busy || !!pending} onClick={() => void loadCatalog(true)}
        className="inline-flex cursor-pointer items-center gap-1 text-xs text-[var(--studio-accent)] disabled:opacity-60">
        <RefreshCw className={'size-3 ' + (pending ? 'animate-spin' : '')}/>{pending ? '正在核对' : '刷新版本'}
      </button>
    </div>
    <p className="mt-2 text-xs leading-5 text-muted-foreground">
      {pin === 'auto' ? '自动匹配推荐稳定版' : '已指定新建版本'}{catalog && ' · ' + sources[catalog.source]}
      {item ? '。优先复用已有实例，选版只影响新建。' : lost ? '。请重新选择，不会自动改用其他版本。' : '。暂无已核验的推荐版本，不会自动租卡。'}
    </p>
    {!!(message || problem) && <p role="status" className="mt-1 text-xs leading-5 text-amber-600 dark:text-amber-400">{problem || message}</p>}
    <button type="button" className="mt-2 inline-flex cursor-pointer items-center gap-1 text-xs font-medium" disabled={busy}
      aria-expanded={expanded} onClick={() => toggle(!expanded)}>
      <ChevronDown className={'size-3.5 ' + (expanded ? 'rotate-180' : '')} />高级设置 · 选择版本
    </button>
    {expanded && <div className="mt-2 space-y-2 border-t border-[var(--studio-border)] pt-2 text-xs">
      <label className="block">新建实例使用的版本
        <select aria-label="新建实例使用的版本" disabled={busy || !!pending} value={pin} onChange={e => select(e.currentTarget.value)}
          className="mt-1.5 block w-full rounded-lg border border-[var(--studio-border)] bg-[var(--studio-surface)] p-2 text-sm">
          <option value="auto">自动匹配推荐稳定版</option>
          {lost && !rows.some(b => b.id === pin) && <option disabled value={pin}>已下线 · {pin}</option>}
          {rows.map(b => <option key={b.id} value={b.id} disabled={!b.enabled || !b.compatible}>
            {channels[b.channel]} · {b.release} · {b.id}{!b.compatible ? '（需更新客户端）' : !b.enabled ? '（已停用）' : ''}
          </option>)}
        </select>
      </label>
      <p className="break-all leading-5 text-muted-foreground">{item ?
        (provider === 'xgc' ? '镜像 ID ' + item.image : '商店版本 ' + item.podTag) + ' · 构建 ' + item.id :
        '仅列出随风签名清单中的版本。版本停用或不兼容时仍可尝试连接原工作区。'}</p>
      {item?.channel === 'preview' && <p className="text-amber-600">体验版适合测试。请先备份重要工程。</p>}
    </div>}
  </section>
}
