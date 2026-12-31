// Suifeng Studio · only a deliberate user action opens a platform page or requests prices.
import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Cloud, ExternalLink, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { isCloud, isXgcClient, requestConnection } from '@/shared/lib/compute'
import { telaApi } from '@/shared/lib/telaBridge'
import { XgcAccount } from './XgcAccount'
import { CloudCatalog } from './CloudCatalog'

export const CY_INVITE = 'https://www.chenyu.cn/console/login?invitationCode=IYYJHH'
const CY_KEYS = 'https://www.chenyu.cn/console/APIOpen'
export type Provider = 'xgc' | 'chenyu' | 'custom'
const labels = { xgc: '仙宫云', chenyu: '晨羽智云', custom: '其他实例' }
const accounts: Provider[] = ['xgc', 'chenyu']
export function PlatformPicker({ value, onChange, settings = false, disabled = false }: {
  value: Provider; onChange: (p: Provider) => void; settings?: boolean; disabled?: boolean
}) {
  const platforms: Provider[] = settings ? accounts : [...accounts, 'custom']
  return <div role="group" aria-label="选择云端平台" className="flex gap-1 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)] p-1">
    {platforms.map(id => <button type="button" key={id} disabled={disabled} aria-pressed={id === value}
      className={'flex-1 cursor-pointer rounded-lg px-2 py-2 text-sm font-medium transition disabled:cursor-default ' +
        (id === value ? 'bg-[var(--studio-surface)] text-[var(--studio-accent)] shadow-sm ring-1 ring-blue-500/25' : 'text-muted-foreground hover:text-foreground')}
      onClick={() => onChange(id)}>{labels[id]}</button>)}
  </div>
}
export function ChenyuInvite() {
  return <a className="inline-flex items-center gap-1 text-xs text-[var(--studio-accent)] hover:underline"
    href={CY_INVITE} target="_blank" rel="noopener noreferrer" onClick={e => {
      e.preventDefault(); void telaApi.openExternalUrl(CY_INVITE)
    }}>注册晨羽智云（随风邀请）<ExternalLink className="size-3" /></a>
}
type Price = { name: string; hour: number }
type Snapshot = { configured: boolean; rows?: Price[] }
export function ChenyuAccount({ connect, busy = false }: { connect?: () => void; busy?: boolean }) {
  const launch = connect ?? (() => requestConnection('chenyu'))
  const [configured, setConfigured] = useState<boolean>()
  const [editing, setEditing] = useState(false)
  const [key, setKey] = useState('')
  const [loading, setLoading] = useState(false)
  const [rows, setRows] = useState<Price[]>()
  const [error, setError] = useState('')
  const locked = loading || busy
  useEffect(() => {
    if (!isXgcClient()) return
    let live = true
    function refresh() {
      void invoke<Snapshot>('chenyu_control', { action: 'status', payload: {} }).then(r => {
        if (live) { setConfigured(r.configured); setKey(''); setEditing(false) }
      }).catch(e => { if (live) setError(String(e)) })
    }
    refresh()
    const sync = () => { setRows(undefined); refresh() }
    window.addEventListener('studio-chenyu-change', sync)
    return () => { live = false; window.removeEventListener('studio-chenyu-change', sync) }
  }, [])
  async function request(action: 'save' | 'prices' | 'clear', form?: HTMLFormElement) {
    if (!isXgcClient() || locked) return
    setLoading(true); setError(''); setKey(''); setRows(undefined)
    try {
      const reply = await invoke<Snapshot>('chenyu_control', { action, payload: action === 'save' ? { token: key } : {} })
      if (action !== 'prices') window.dispatchEvent(new Event('studio-chenyu-change'))
      setConfigured(reply.configured); setRows(reply.rows); setEditing(false)
      if (form?.isConnected) launch()
    } catch (e) { setError(String(e)) } finally { setLoading(false) }
  }
  return <div className="flex flex-col gap-3">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <ChenyuInvite />
      <button type="button" className="inline-flex cursor-pointer items-center gap-1 text-xs text-[var(--studio-accent)]" onClick={() => void telaApi.openExternalUrl(CY_KEYS)}>获取 API Key<ExternalLink className="size-3" /></button>
    </div>
    <p className="text-xs leading-5 text-muted-foreground">API Key 保存在 Windows 凭据管理器。自动连接需要该实例的 Jupyter 接受平台登录凭据。启动时仅重连上次使用的实例，切回本地即可取消。新建实例前会单独确认费用。</p>
    {configured === undefined && !error && <p role="status" className="text-xs">正在读取本机设置…</p>}
    {configured !== undefined && (!configured || editing ? isCloud() ? <p className="text-xs">请先切回本地再设置 API Key。</p> :
      <form className="flex flex-col gap-2" autoComplete="off" onSubmit={e => { e.preventDefault(); void request('save', e.currentTarget) }}>
        <div className="flex items-center gap-2">
          <Input type="password" aria-label="晨羽智云 API Key" autoComplete="new-password" spellCheck={false}
            placeholder="粘贴晨羽 API Key" maxLength={2048} required disabled={locked} value={key} onChange={e => setKey(e.target.value)} />
          </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={locked || !key.trim()}>保存并连接</Button>
          <Button type="button" variant="secondary" disabled={locked || !key.trim()} onClick={() => void request('save')}>仅保存</Button>
        </div>
        {editing && <div className="flex gap-2">
          <Button type="button" variant="secondary" disabled={locked} onClick={() => { setEditing(false); setKey(''); setError('') }}>取消</Button>
          <Button type="button" variant="ghost" disabled={locked} onClick={() => void request('clear')}>移除本机密钥</Button>
        </div>}
      </form> :
      <div className="flex flex-wrap gap-2">
        {(!isCloud() || connect) && <Button type="button" disabled={locked} onClick={launch}><Cloud />{isCloud() ? '重新连接晨羽智云' : '连接晨羽智云'}</Button>}
        <Button type="button" variant="secondary" disabled={locked} onClick={() => void request('prices')}><RefreshCw className={loading ? 'animate-spin' : ''}/>查看显卡与参考价</Button>
        {!isCloud() && <Button type="button" variant="ghost" size="sm" disabled={locked} onClick={() => setEditing(true)}>更换或移除</Button>}
      </div>)}
    {loading && <p role="status" className="text-xs">正在查询晨羽智云…</p>}
    {rows && <div role="status" className="rounded-lg bg-[var(--studio-surface-2)] p-3 text-xs">
      <div className="max-h-28 overflow-y-auto">
        {rows.map(({ name, hour }, index) => <div key={index} className="flex justify-between gap-2 py-1"><span>{name}</span><span className="tabular-nums">¥{hour} / 卡时</span></div>)}
      </div>
      <p className="mt-1 text-muted-foreground">{rows.length ? '以上为平台列出的规格。实际库存与费用以部署时为准。' : '暂未查到可用规格，请稍后再试。'}</p>
    </div>}
    {error && <p role="alert" className="text-sm text-rose-500">{error}</p>}
  </div>
}
export function CloudSettings() {
  const [provider, setProvider] = useState<Provider>('xgc')
  return <div className="flex max-w-xl flex-col gap-4">
    <PlatformPicker value={provider} onChange={setProvider} settings />
    {provider !== 'custom' && <CloudCatalog provider={provider} />}
    {provider === 'chenyu' ? <ChenyuAccount /> : <XgcAccount />}
  </div>
}
