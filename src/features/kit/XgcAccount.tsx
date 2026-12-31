// Suifeng Studio. The native credential store returns only a configured flag.
import { useEffect, useState } from 'react'
import { Cloud, ExternalLink, Loader2, ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { isCloud, requestConnection, xgcControl } from '@/shared/lib/compute'
import { telaApi } from '@/shared/lib/telaBridge'

const links = [
  ['获取访问令牌', 'https://www.xiangongyun.com/console/user/accesstoken'],
  ['注册仙宫云（随风推荐）', 'https://www.xiangongyun.com/register/H4V8MX']
]
type Status = { configured: boolean }
export function XgcAccount({ busy = false, connect }: { busy?: boolean; connect?: () => void }) {
  const [configured, setConfigured] = useState<boolean>()
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [token, setToken] = useState('')
  const locked = busy || saving
  useEffect(() => {
    let live = true
    const update = () => {
      void xgcControl<Status>('status').then(v => {
        if (live) { setConfigured(v.configured); setError(''); setEditing(false); setToken('') }
      }).catch(e => { if (live) setError(String(e)) })
    }
    update()
    window.addEventListener('studio-xgc-changed', update)
    return () => { live = false; window.removeEventListener('studio-xgc-changed', update) }
  }, [])
  async function change(clear = false, useNow = false, form?: HTMLFormElement) {
    if (locked || isCloud()) return
    setError(''); setSaving(true); setToken('')
    try {
      await xgcControl<Status>(clear ? 'clear' : 'save', clear ? {} : { token })
      setConfigured(!clear); setEditing(false)
      window.dispatchEvent(new Event('studio-xgc-changed'))
      if (useNow && form?.isConnected) launch()
    } catch (e) { setError(String(e)) } finally { setSaving(false) }
  }
  const launch = connect ?? (() => requestConnection('xgc'))
  return <div className="flex flex-col gap-3 text-sm">
    {configured === undefined && !error && <p role="status">正在读取本机设置…</p>}
    {configured && !editing && <>
      <div className="flex flex-wrap items-center gap-2">
        <ShieldCheck className="size-4 text-emerald-500" />
        <span className="mr-auto">访问令牌已保存在此 Windows 账户</span>
        {!isCloud() && <Button variant="ghost" size="sm" disabled={locked} onClick={() => setEditing(true)}>更换或移除</Button>}
      </div>
      {(!isCloud() || connect) && <Button disabled={locked} onClick={launch}>
        {busy ? <Loader2 className="animate-spin" /> : <Cloud />}
        {busy ? '处理中…' : isCloud() ? '重新连接仙宫云' : '连接仙宫云'}
      </Button>}
      <p className="text-xs leading-5 text-muted-foreground">{isCloud() ? '切回本地后可更换或移除令牌。' : '优先连接已有实例。开机或新建前会请你确认计费。'}</p>
    </>}
    {(configured === false || editing) && (isCloud() ? <p>请先切回本地，再设置仙宫云访问令牌。</p> :
      <form autoComplete="off" className="flex flex-col gap-3" onSubmit={e => { e.preventDefault(); void change(false, true, e.currentTarget) }}>
        <label className="text-sm font-medium">仙宫云访问令牌
          <Input type="password" className="mt-1.5" required value={token} autoComplete="new-password"
            autoCapitalize="none" spellCheck={false} maxLength={2048} disabled={locked}
            placeholder="粘贴访问令牌" onChange={e => setToken(e.target.value)} />
        </label>
        <p className="text-xs leading-5 text-muted-foreground">登录仙宫云，在「账号管理 → 访问令牌」复制令牌。令牌保存在 Windows 凭据管理器。连接时优先查找已开机的实例，付费前需要确认。</p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-[var(--studio-accent)]">
          {links.map(([label, url]) => <button key={url} type="button" className="inline-flex cursor-pointer items-center gap-1" onClick={() => void telaApi.openExternalUrl(url)}>{label}<ExternalLink className="size-3"/></button>)}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={locked || !token.trim()}>{saving ? '处理中…' : '保存并连接'}</Button>
          <Button type="button" variant="secondary" disabled={locked || !token.trim()} onClick={() => void change()}>仅保存</Button>
          {editing && <>
            <Button type="button" variant="secondary" disabled={locked} onClick={() => { setToken(''); setEditing(false); setError('') }}>取消</Button>
            <Button type="button" variant="ghost" disabled={locked} onClick={() => void change(true)}>移除本机令牌</Button>
          </>}
        </div>
        {editing && <p className="text-xs text-muted-foreground">移除令牌不会关机或停止计费。</p>}
      </form>)}
    {error && <p role="alert" className="text-sm text-rose-500">{error}</p>}
  </div>
}
