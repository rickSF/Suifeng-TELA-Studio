// Suifeng TELA Studio · both workspaces keep their own projects and model inventory.
import { useEffect, useState } from 'react'
import { ChevronDown, Cloud, CloudDownload, Cpu, ExternalLink, Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { canSwitch, checkInstance, cloudAddress, isCloud, pullRecord, switchCompute, type RemoteTask } from '@/shared/lib/compute'
import { telaApi } from '@/shared/lib/telaBridge'
import { useStudioStore } from '@/stores/useStudioStore'

const register = 'https://www.xiangongyun.com/register/H4V8MX'
const image = 'https://www.xiangongyun.com/image/detail/f06bf1e8-1e08-4884-9f83-acecd07893c0?r=H4V8MX'
function showSwitch() { window.dispatchEvent(new Event('studio-connect')) }
function lastAddress() {
  try { return cloudAddress() || localStorage.getItem('studio:last-endpoint') || '' } catch { return cloudAddress() }
}
export function ComputeButton({ invite = false }: { invite?: boolean }) {
  if (!canSwitch() || (invite && isCloud())) return null
  const Icon = isCloud() || invite ? Cloud : Cpu
  return <button type="button" title="切换本地与云端算力" onClick={showSwitch}
    className={`inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition hover:bg-blue-500/10 ${isCloud() || invite ? 'border-blue-500/30 bg-blue-500/5 text-[var(--studio-accent)]' : 'border-[var(--studio-border)] text-foreground'}`}>
    <Icon className="size-4" />
    {invite ? '无显卡？连接云端' : isCloud() ? '云端算力' : '本地算力'}
    <ChevronDown className="size-3" />
  </button>
}

const labels: Record<string, string> = {
  quick_run_video: '快速视频', quick_run_image: '快速图片', quick_upscale_video: '视频超清',
  render_shot: '生成分镜', export_project_movie: '导出成片', create_mv_project: '导演 MV',
  run_studio_media: '配音与字幕', optimize_prompt: '提示词优化'
}
export function ComputeDialog() {
  const cloud = isCloud()
  const doctor = useStudioStore(s => s.doctor)
  const [open, setOpen] = useState(false)
  const [endpoint, setEndpoint] = useState(lastAddress)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [offline, setOffline] = useState(false)
  const [recent, setRecent] = useState<RemoteTask[]>([])
  const [edit, setEdit] = useState(!cloud)
  const [discard, setDiscard] = useState(false)
  const project = useStudioStore(s => s.activeProject)
  const dirty = useStudioStore(s => s.dirty)
  const [carry, setCarry] = useState(false)
  useEffect(() => {
    const show = () => { setOpen(true) }
    window.addEventListener('studio-connect', show)
    return () => window.removeEventListener('studio-connect', show)
  }, [])
  useEffect(() => {
    if (!cloud) return
    let live = true
    async function refresh() {
      try {
        const rows = await checkInstance()
        if (live) { setRecent(rows); setOffline(false) }
      } catch { if (live) setOffline(true) }
    }
    void refresh()
    const id = window.setInterval(() => void refresh(), open ? 8500 : 15000)
    return () => { live = false; clearInterval(id) }
  }, [cloud, open])
  if (!canSwitch()) return null

  async function change(connect: boolean) {
    if (busy) return
    setBusy(true)
    setError('')
    const secret = password
    setPassword('')
    try {
      const state = useStudioStore.getState()
      if (state.saving) throw new Error('工程正在保存，请稍后再切换。')
      if (state.dirty && !(discard && offline)) {
        await state.flushSave()
        if (useStudioStore.getState().dirty) throw new Error('工程尚未保存。请检查连接，保存成功后再切换。')
      }
      if (!cloud && (state.engine?.gpuBusy || state.engine?.activeJobs)) {
        throw new Error('本地任务仍在运行，请等待完成后再切换。')
      }
      const projectId = carry && !discard && !offline && connect !== cloud ? project?.id : undefined
      if (projectId && (state.engine?.gpuBusy || state.engine?.activeJobs)) {
        throw new Error('请在任务完成后复制工程，或取消勾选，只切换算力。')
      }
      if (connect) await switchCompute(endpoint.trim(), secret, projectId)
      else await switchCompute(undefined, undefined, projectId)
    } catch (e) {
      setBusy(false)
      setError(String(e).replace(/^Error:\s*/, ''))
    }
  }
  return <>
    {offline && !open && <button onClick={showSwitch} className="fixed left-1/2 top-16 z-[110] -translate-x-1/2 cursor-pointer rounded-xl border border-amber-500/40 bg-[var(--studio-surface)] px-4 py-2 text-sm shadow-lg">
      云端连接中断 · 正在重试，未切到本机。查看连接
    </button>}
    <Dialog open={open} onOpenChange={v => {
      if (busy) return
      setOpen(v); setPassword(''); setError(''); setEdit(!cloud); setDiscard(false); setCarry(false)
    }}>
      <DialogContent overlayClassName="z-[120]" className="z-[121] max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>切换算力</DialogTitle>
          <DialogDescription>本地和云端各自保存项目、历史及模型。切换前会保存当前工程，未提交的表单请先备份。</DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-3 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/60 p-3">
          {cloud ? <Cloud className="size-5 shrink-0 text-[var(--studio-accent)]" /> : <Cpu className="size-5 shrink-0" />}
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold">{cloud ? cloudAddress() : '当前使用本地算力'}</div>
            <div className="mt-1 text-xs text-muted-foreground">
              {offline ? '连接中断，请检查实例或重新登录' : [doctor?.gpuName || '未检测到显卡', doctor?.inventory.videoReady ? 'H3 视频已就绪' : 'H3 视频未就绪'].join(' · ')}
            </div>
          </div>
        </div>
        {cloud && !!recent.length && <div>
          <h3 className="mb-1.5 text-xs font-semibold">云端近期任务 · 成片可在生成历史取回</h3>
          <div className="max-h-28 overflow-y-auto text-xs">
            {recent.map(t => <div className="flex items-center justify-between gap-2 py-1" key={t.id}>
              <span>{labels[t.cmd] || t.cmd}</span><code className="text-muted-foreground">{t.id.slice(3,11)}</code>
              <span>{new Date(t.created).toLocaleTimeString()}</span>
              <span>{t.status === 'succeeded' ? '已完成' : t.status === 'failed' ? '失败' : '运行中'}</span>
            </div>)}
          </div>
        </div>}
        {project && !(cloud && edit) && !discard && <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-[var(--studio-border)] px-3 py-2.5 text-sm">
          <input className="mt-1 shrink-0" type="checkbox" checked={carry} disabled={busy || (offline && !carry)} onChange={e => setCarry(e.target.checked)} />
          <span className="min-w-0">
            <span className="block truncate font-semibold">同时把「{project.title}」复制到{cloud ? '本地' : '云端'}</span>
            <span className="mt-1 block text-xs leading-5 text-muted-foreground">复制分镜、提示词和引用的音视频、图片，最多 8 GB。保留原工程，完成后打开新副本。角色卡和模型需在目标端另备。</span>
          </span>
        </label>}
        {cloud && <div className="flex gap-2">
          <Button disabled={busy || (carry && offline && !discard)} className="flex-1" onClick={() => void change(false)}><Cpu /> 切回本地</Button>
          <Button disabled={busy} variant="secondary" onClick={() => {setEdit(!edit); setCarry(false); setPassword('')}}><RefreshCw /> 重新连接</Button>
        </div>}
        {edit && <form className="flex flex-col gap-3" autoComplete="off" onSubmit={e => {e.preventDefault(); void change(true)}}>
          <label className="text-sm font-medium">已运行实例的 Studio 服务地址
            <Input className="mt-1.5" type="url" spellCheck={false} disabled={busy} required placeholder="https://你的实例服务域名" value={endpoint} onChange={e => setEndpoint(e.target.value)} />
          </label>
          <label className="text-sm font-medium">Studio 访问密码
            <Input className="mt-1.5" type="password" autoComplete="new-password" disabled={busy} required value={password} placeholder="仅本次连接使用，请勿输入平台密码" onChange={e => setPassword(e.target.value)} />
          </label>
          <p className="text-xs leading-5 text-muted-foreground">请使用自己可信的专属实例，需开启随风 Studio 算力接入。旧版镜像不兼容。连接后无需本地模型，创作指令和所选素材会发送给该实例。在导演台切换时，可选择复制当前工程。</p>
          <Button type="submit" disabled={busy || !endpoint.trim() || !password.trim()}>
            {busy ? <Loader2 className="animate-spin" /> : <Cloud />} {busy ? '处理中…' : '验证并切到云端'}
          </Button>
          <div className="flex items-center gap-4 text-xs text-[var(--studio-accent)]">
            {[[register,'仙宫云注册（随风推荐）'],[image,'查看镜像版本']].map(([url,label]) =>
              <button key={url} type="button" className="inline-flex cursor-pointer items-center gap-1" onClick={() => void telaApi.openExternalUrl(url)}>{label}<ExternalLink className="size-3"/></button>)}
          </div>
        </form>}
        {busy && carry && <p className="text-sm text-muted-foreground">正在同步并校验工程，请勿关闭窗口…</p>}
        {error && <p role="alert" className="text-sm text-rose-500">{error}</p>}
        {cloud && offline && dirty && <label className="text-xs"><input type="checkbox" checked={discard} onChange={e => setDiscard(e.target.checked)} /> 放弃本次未保存的修改并切换</label>}
        <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-xs leading-5">只连接已运行的实例。切回本地或关闭软件不会停止云端任务和计费。请在仙宫云控制台管理实例和存储。</p>
      </DialogContent>
    </Dialog>
  </>
}

export function PullButton({ id }: { id: string }) {
  const [busy, setBusy] = useState(false)
  const toast = useStudioStore(s => s.pushToast)
  if (!isCloud()) return null
  return <Button size="sm" variant="secondary" disabled={busy} onClick={async () => {
    setBusy(true)
    try {
      const result = await pullRecord(id)
      toast('success', result.existing ? '已在本地生成历史中' : '校验通过，已存入本地生成历史和 outputs/cloud')
    } catch (e) { toast('error', String(e)) } finally { setBusy(false) }
  }}>{busy ? <Loader2 className="animate-spin"/> : <CloudDownload />}{busy ? '取回中…' : '取回本地'}</Button>
}
