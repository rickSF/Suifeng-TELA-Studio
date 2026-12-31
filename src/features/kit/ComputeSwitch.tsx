import { waitForChenYu } from '@/shared/lib/chenyuWait'
import { countQueue, useQueue } from '@/stores/renderQueue'
// Suifeng TELA Studio · both workspaces keep their own projects and model inventory.
import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Cloud, CloudDownload, Cpu, ExternalLink, Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { XgcAccount } from './XgcAccount'
import { assertMagiIdle } from './magi2'
import { ChenyuAccount, PlatformPicker, type Provider } from './CloudProviders'
import { connectChenYu, connectRunningXgc, managedChenyu, type ChenYuChoice, isXgcClient, reloadStudio, xgcControl, type XgcChoice } from '@/shared/lib/compute'
import { canSwitch, checkInstance, cloudAddress, isCloud, pullRecord, switchCompute, type RemoteTask } from '@/shared/lib/compute'
import { telaApi } from '@/shared/lib/telaBridge'
import { useStudioStore } from '@/stores/useStudioStore'
import { CloudCatalog, loadCatalog, selectedVersion } from './CloudCatalog'

const register = 'https://www.xiangongyun.com/register/H4V8MX'
function showSwitch() { window.dispatchEvent(new Event('studio-connect')) }
function currentProvider(): Provider {
  if (isCloud() && isXgcClient()) {
    if (managedChenyu()) return 'chenyu'
    if (/^https:\/\/[a-z0-9-]+-80\.container\.x-gpu\.com$/.test(cloudAddress())) return 'xgc'
    try { return sessionStorage.getItem('studio:provider') === 'chenyu' ? 'chenyu' : 'custom' } catch { return 'custom' }
  }
  return 'xgc'
}
function lastAddress(p: Provider = currentProvider()) {
  if (isCloud() && p === currentProvider()) return cloudAddress()
  try { return localStorage.getItem(p === 'xgc' ? 'studio:last-endpoint' : 'studio:last-endpoint:' + p) || '' } catch { return '' }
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
  const native = isXgcClient()
  const [manual, setManual] = useState(!native || currentProvider() === 'custom')
  const [pair, setPair] = useState<Extract<ChenYuChoice, {kind: 'choose'}> & {existingOnly?: boolean}>()
  const [offer, setOffer] = useState<Extract<ChenYuChoice, {kind: 'quote'}>>()
  const requested = useRef(false)
  const switching = useRef(false)
  const waiting = useRef<AbortController | null>(null)
  const [canStopWaiting, setCanStopWaiting] = useState(false)
  useEffect(() => () => waiting.current?.abort(), [])
  const [provider, setProvider] = useState<Provider>(currentProvider)
  const [quote, setQuote] = useState<Extract<XgcChoice, {kind: 'quote'}> & { choice?: string }>()
  const [attempts, setAttempts] = useState(0)
  const [releasing, setReleasing] = useState(false)
  const [progress, setProgress] = useState('')
  const managed = native && cloud && /^https:\/\/[a-z0-9-]+-80\.container\.x-gpu\.com$/.test(cloudAddress())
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
  function selectProvider(next: Provider) {
    setProvider(next); setPassword(''); setError(''); setAttempts(0); setQuote(undefined)
    setOffer(undefined)
    setPair(undefined)
    setManual(next === 'custom' || !native)
    setEndpoint(lastAddress(next))
  }
  useEffect(() => {
    const show = (e: Event) => {
      if (switching.current) return
      const detail = e instanceof CustomEvent ? e.detail : null
      if (native && !cloud && (detail?.provider === 'chenyu' || detail?.provider === 'xgc')) {
        selectProvider(detail.provider)
        setEdit(true); setCarry(false); setDiscard(false)
        requested.current = detail.connect === true
      }
      setOpen(true)
    }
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
  useEffect(() => {
    if (open && requested.current) {
      requested.current = false
      void change(true, 'auto')
    }
  }, [open, provider])
  if (!canSwitch()) return null

  async function change(connect: boolean, mode: 'manual' | 'auto' | 'existing' | 'release' = 'manual', start?: string, ticket?: string) {
    if (busy || switching.current) return
    switching.current = true
    setBusy(true)
    setError('')
    setProgress(mode === 'existing' ? '正在核对已开机实例…' : mode === 'release' ? '正在核对任务和关机状态…' : mode === 'auto' ? start ? '正在请求显卡。缺卡时最多尝试 4 次，有卡即停止重试。启动可能需要几分钟。' : '正在查找实例并检查连接…' : '')
    setQuote(undefined)
    setOffer(undefined)
    setReleasing(false)
    setPair(undefined)
    const secret = password
    setPassword('')
    try {
      const state = useStudioStore.getState()
      if (countQueue(useQueue.getState()) && !(cloud && offline && !connect && mode !== 'release')) {
        throw new Error('请先在「任务队列」等当前任务结束，或取消等待中的任务，再切换算力或关机。')
      }
      if (state.saving) throw new Error('工程正在保存，请稍后再切换。')
      if (state.dirty && !(discard && offline)) {
        await state.flushSave()
        if (useStudioStore.getState().dirty) throw new Error('工程尚未保存。请检查连接，保存成功后再切换。')
      }
      if (!cloud && (state.engine?.gpuBusy || state.engine?.activeJobs)) {
        throw new Error('本地任务仍在运行，请等待完成后再切换。')
      }
      const latest = useStudioStore.getState()
      if (!cloud && Object.values(latest.liveJobs).some(j =>
        ['queued', 'in_progress', 'saving'].includes(j.status))) {
        throw new Error('本地仍有排队或运行中的任务，完成后再切换。')
      }
      const projectId = carry && !discard && !offline && connect !== cloud ? project?.id : undefined
      if (projectId && (state.engine?.gpuBusy || state.engine?.activeJobs)) {
        throw new Error('请在任务完成后复制工程，或取消勾选，只切换算力。')
      }
      if (!connect && cloud && !offline && !discard && mode !== 'release') await assertMagiIdle()
      if (mode === 'release') {
        if (carry || offline || discard || state.engine?.gpuBusy || state.engine?.activeJobs) {
          throw new Error('请确认任务已完成、工程已取回且云端连接正常。')
        }
        await assertMagiIdle()
        const result = await xgcControl<XgcChoice>('release', { confirmed: true })
        if (result.kind !== 'released') throw new Error('请在控制台核对关机状态。')
        reloadStudio()
        return
      }
      const version = provider === 'custom' ? 'auto' : selectedVersion(provider)
      if ((mode === 'auto' || mode === 'existing') && provider !== 'custom' && !cloud) {
        // Fetch only public metadata. A refresh cannot rent or wake any machine.
        setProgress('正在核对版本和实例状态…')
        await loadCatalog(true)
        const latest = useStudioStore.getState()
        if (countQueue(useQueue.getState()) || latest.saving || latest.dirty || latest.engine?.gpuBusy ||
            latest.engine?.activeJobs || Object.values(latest.liveJobs).some(j => ['queued','in_progress','saving'].includes(j.status))) {
          throw new Error('有新的任务或未保存的工程，请处理后再连接。')
        }
        if (selectedVersion(provider) !== version) throw new Error('所选版本已变化，请重新连接。')
      }
      if (mode === 'existing') {
        if (cloud || provider !== 'xgc' || ticket) throw new Error('请从本地重新选择仙宫云实例。')
        const result = await connectRunningXgc(version, start, projectId)
        if (result.kind === 'connected') { reloadStudio(result.projectId); return }
        setPair({ ...result, existingOnly: true })
        setBusy(false)
        return
      }
      if (mode === 'auto' && provider === 'chenyu') {
        setProgress(ticket ? '正在复核晨羽报价并等待实例就绪。请勿重复下单。' : '正在查找晨羽实例。没有实例时核对应用版本与报价，缺卡时最多查询 4 次。')
        let result = await connectChenYu(start, projectId, ticket, version)
        if (result.kind === 'waiting') {
          if (ticket || projectId || cloud) throw new Error('请等实例就绪后再连接，不要重复开机。')
          const controller = new AbortController()
          waiting.current = controller
          result = await waitForChenYu(result, controller.signal, choice => {
            const state = useStudioStore.getState()
            if (isCloud() || countQueue(useQueue.getState()) || state.saving || state.dirty ||
                state.engine?.gpuBusy || state.engine?.activeJobs ||
                Object.values(state.liveJobs).some(j => ['queued','in_progress','saving'].includes(j.status))) {
              throw new Error('本地状态已变化，已停止自动连接。请先检查任务和工程。')
            }
            return connectChenYu(choice, undefined, undefined, version)
          }, (idle, elapsed) => {
            setCanStopWaiting(idle)
            setProgress(idle
              ? `晨羽实例正在启动，已等待 ${elapsed} 秒。将自动重试同一实例，最多等待 10 分钟，不会新开机器。`
              : '正在检查原实例并尝试配对…')
          })
        }
        if (result.kind === 'connected') { reloadStudio(result.projectId); return }
        if (result.kind === 'noCard') setAttempts(result.attempts)
        else if (result.kind === 'quote') setOffer(result)
        else setPair(result)
        setBusy(false)
        return
      }
      if (mode === 'auto') {
        const choice = ticket ? quote?.choice : start
        const result = await xgcControl<XgcChoice>('connect', { start: ticket ? start : undefined, choice, projectId, ticket, version })
        if (result.kind === 'connected') { reloadStudio(result.projectId); return }
        if (result.kind === 'noCard') setAttempts(result.attempts)
        else if (result.kind === 'quote' && !cloud) setQuote({ ...result, choice })
        else if (result.kind === 'choose') setPair(result)
        else throw new Error('请先切回本地，再启动仙宫云。')
        setBusy(false)
        return
      }
      if (connect) {
        if (native && (provider === 'chenyu' || secret.trim().startsWith('sk-'))) {
          throw new Error('请在「晨羽智云」中保存 API Key 并自动连接。')
        }
        await switchCompute(endpoint.trim(), secret, projectId, provider)
      }
      else await switchCompute(undefined, undefined, projectId)
    } catch (e) {
      setBusy(false)
      setError(String(e).replace(/^Error:\s*/, ''))
    } finally {
      waiting.current = null
      setCanStopWaiting(false)
      switching.current = false
    }
  }
  return <>
    {offline && !open && <button onClick={showSwitch} className="fixed left-1/2 top-16 z-[110] -translate-x-1/2 cursor-pointer rounded-xl border border-amber-500/40 bg-[var(--studio-surface)] px-4 py-2 text-sm shadow-lg">
      云端连接中断 · 正在重试，未切到本机。查看连接
    </button>}
    <Dialog open={open} onOpenChange={v => {
      if (busy) return
      setOpen(v); setPassword(''); setError(''); setEdit(!cloud); setDiscard(false); setCarry(false)
      setReleasing(false); selectProvider(currentProvider())
    }}>
      <DialogContent overlayClassName="z-[120]" className="z-[121] flex max-h-[90vh] max-w-lg flex-col gap-4 overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{attempts ? '暂时没有可用显卡' : quote || offer ? '确认使用付费算力' : releasing ? '关机并释放 GPU' : '切换算力'}</DialogTitle>
          <DialogDescription>{attempts ? '本次自动刷新已结束。' : offer ? '晨羽智云按实际用量收费。' : quote ? '仙宫云按实际用量收费。' : releasing ? '关机后将切回本地。' : '本地和云端分别保存项目、历史及模型。切换前会保存当前工程，未提交的表单请先备份。'}</DialogDescription>
        </DialogHeader>
        {attempts ? <>
          <p className="text-sm" role="alert">已查询 {attempts} 次，当前没有可用的{provider === 'chenyu' ? '兼容显卡' : ' RTX 4090'}。请稍后再试。</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setAttempts(0)}>知道了</Button>
            {provider === 'chenyu'
              ? <Button onClick={() => selectProvider('xgc')}>查看仙宫云</Button>
              : <Button onClick={() => selectProvider('chenyu')}>查看晨羽智云</Button>}
          </div>
        </> : offer ? <>
          <p className="break-all text-sm">新建 {offer.title} · {offer.tag}，{offer.gpu} × 1</p>
          <p className="break-all text-xs text-muted-foreground">{offer.release} · 构建 {offer.build}</p>
          <p className="text-sm">显卡 ¥{offer.gpuHour}/小时，应用 ¥{offer.podHour}/小时。磁盘和流量等另按平台账单结算。</p>
          <p className="text-sm leading-6">切回本地不会停止计费。用完请到晨羽控制台关机。{carry && '复制工程会上传所引用的素材。'}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setOffer(undefined)}>取消</Button>
            <Button onClick={() => void change(true, 'auto', undefined, offer.ticket)}>确认计费并连接</Button>
          </div>
        </> : quote ? <>
          <p className="text-sm leading-6">{quote.subject === 'new' ? '新建专属实例，系统盘扩容 ' + quote.diskExpandGb + ' GB' : '启动已保留的专属实例'}，浙江一区，{quote.gpu} × {quote.gpuCount}。缺卡时最多尝试 4 次。开机后持续计费，释放 GPU 后保留磁盘仍可能产生费用。</p>
          <p className="break-all text-xs text-muted-foreground">{quote.subject === 'new' ? quote.release + ' · 构建 ' + quote.build : '原机保留版本'} · 镜像 {quote.image}</p>
          {quote.subject === 'new' && quote.imageHour != null && <p className="text-xs">镜像标价 ¥{quote.imageHour}/小时，另计显卡、扩容和流量等费用。</p>}
          {quote.subject !== 'new' && quote.hour != null && <p className="text-xs">原机参考价 ¥{quote.hour}/小时，以平台实时报价为准。</p>}
          <p className="text-sm">请先核对平台实时价格。{carry && '复制工程还会上传所引用的素材。'}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setQuote(undefined)}>取消</Button>
            <Button variant="secondary" onClick={() => void telaApi.openExternalUrl(quote.subject === 'new' ? 'https://www.xiangongyun.com/deploy?image=' + encodeURIComponent(quote.image) : 'https://www.xiangongyun.com/console/instance')}>查看价格</Button>
            <Button onClick={() => void change(true, 'auto', quote.subject, quote.ticket)}>确认计费并连接</Button>
          </div>
        </> : releasing ? <>
          <p className="text-sm leading-6">请先取回需要的成片，并确认其他窗口没有任务。关机后保留磁盘，可能继续产生存储费。</p>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => setReleasing(false)}>取消</Button>
            <Button onClick={() => void change(false, 'release')}>确认关机并释放 GPU</Button>
          </div>
        </> : <>
        <div className="flex items-center gap-3 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/60 p-3">
          {cloud ? <Cloud className="size-5 shrink-0 text-[var(--studio-accent)]" /> : <Cpu className="size-5 shrink-0" />}
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold">{cloud ? (managedChenyu() ? '晨羽智云 · Studio' : cloudAddress()) : '当前使用本地算力'}</div>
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
          <Button disabled={busy} variant="secondary" onClick={() => {setEdit(!edit); setCarry(false); selectProvider(currentProvider())}}><RefreshCw /> 重新连接</Button>
        </div>}
        {cloud && managed && !edit && <Button variant="secondary" disabled={busy || carry || offline || discard} onClick={() => setReleasing(true)}>关机并释放 GPU</Button>}
        {edit && native && !cloud && <PlatformPicker value={provider} disabled={busy} onChange={selectProvider} />}
        {edit && native && !cloud && !manual && !pair && provider !== 'custom' && <CloudCatalog provider={provider} busy={busy} />}
        {edit && native && !manual && !pair && provider === 'chenyu' && <ChenyuAccount busy={busy} connect={() => void change(true, 'auto')} />}
        {edit && native && !manual && !pair && provider === 'xgc' && <XgcAccount busy={busy} connect={() => void change(true, 'auto')} />}
        {edit && native && !cloud && !manual && !pair && provider === 'xgc' &&
          <Button variant="secondary" disabled={busy} onClick={() => void change(true, 'existing')}>
            只连接已开机实例（不开机、不新建）
          </Button>}
        {edit && pair?.kind === 'choose' && <div className="space-y-2">
          <div className="text-sm font-medium">{pair.existingOnly ? '请选择已开机实例，点击后验证版本并连接' : '发现多个候选，请选你的随风 Studio 实例'}</div>
          {pair.options.map(option => <Button key={option.choice} className="h-auto w-full whitespace-normal break-all py-2" disabled={busy} variant="secondary"
            onClick={() => void change(true, pair.existingOnly ? 'existing' : 'auto', option.choice)}>{option.label}</Button>)}
        </div>}
        {edit && pair && <Button variant="ghost" size="sm" disabled={busy} onClick={() => {setPair(undefined); setPassword('')}}>返回自动连接</Button>}
        {edit && native && !pair && provider === 'xgc' && <>
          <button type="button" aria-expanded={manual} className="inline-flex cursor-pointer items-center gap-1 text-xs text-muted-foreground" disabled={busy}
            onClick={() => { setManual(!manual); setPassword(''); setError('') }}>
            <ChevronDown className={manual ? 'size-4 rotate-180' : 'size-4'} />{manual ? '返回自动连接' : '高级 · 手动连接已有实例'}
          </button>
        </>}
        {edit && manual && (!native || provider !== 'chenyu') && <form className="flex flex-col gap-3" autoComplete="off" onSubmit={e => {e.preventDefault(); void change(true)}}>
          <label className="text-sm font-medium">已运行实例的 Studio 服务地址
            <Input className="mt-1.5" type="url" spellCheck={false} disabled={busy} required placeholder="https://你的实例服务域名" value={endpoint} onChange={e => setEndpoint(e.target.value)} />
          </label>
          <label className="text-sm font-medium">Studio 访问密码
            <Input className="mt-1.5" type="password" autoComplete="new-password" disabled={busy} required value={password} placeholder="仅本次连接使用，请勿输入平台密码" onChange={e => setPassword(e.target.value)} />
          </label>
          <p className="text-xs leading-5 text-muted-foreground">仅连接自己的可信实例，需已启用随风 Studio 算力接入。旧版镜像不兼容。</p>
          <Button type="submit" disabled={busy || !endpoint.trim() || !password.trim()}>
            {busy ? <Loader2 className="animate-spin" /> : <Cloud />} {busy ? '处理中…' : '验证并切到云端'}
          </Button>
          {(!native || provider === 'xgc') && <div className="flex items-center gap-4 text-xs text-[var(--studio-accent)]">
            {[[register,'仙宫云注册（随风推荐）']].map(([url,label]) =>
              <button key={url} type="button" className="inline-flex cursor-pointer items-center gap-1" onClick={() => void telaApi.openExternalUrl(url)}>{label}<ExternalLink className="size-3"/></button>)}
          </div>}
        </form>}
        {busy && progress && <p role="status" className="text-sm text-muted-foreground">{progress}</p>}
        {busy && canStopWaiting && <Button variant="secondary" onClick={() => waiting.current?.abort()}>停止等待（不关机）</Button>}
        {busy && carry && !progress && <p className="text-sm text-muted-foreground">正在同步并校验工程，请勿关闭窗口…</p>}
        {error && <p role="alert" className="text-sm text-rose-500">{error}</p>}
        {cloud && offline && dirty && <label className="text-xs"><input type="checkbox" checked={discard} onChange={e => setDiscard(e.target.checked)} /> 放弃本次未保存的修改并切换</label>}
        <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-xs leading-5">创作指令和所选素材会发送到实例。切回本地或关闭软件不会停止云端任务和计费。
          {native && (cloud ? managed : provider === 'xgc') && <button className="ml-1 cursor-pointer underline" onClick={() => void telaApi.openExternalUrl('https://www.xiangongyun.com/console/instance')}>查看仙宫云控制台</button>}
        </p>
        </>}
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
