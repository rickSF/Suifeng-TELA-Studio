import { restoreProfile } from './magiProfiles'
import {RenderProgress} from './RenderProgress'
import { MagiMedia, mediaProblem, encodeAssets, type Mode, type Asset } from './MagiMedia'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Clapperboard, Download, Loader2, RefreshCw, WandSparkles } from 'lucide-react'
import { invoke } from '@tauri-apps/api/core'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { MagiParameters, parameterError } from './MagiParameters'
import { readLocalJson, writeLocalJson } from '@/shared/lib/studioStorage'
import { MagiRejection, magiDefaults } from './magi2'
import { countQueue, useQueue } from '@/stores/renderQueue'
import { useStudioStore } from '@/stores/useStudioStore'
import { cancelMagi,canProbeMagi, downloadMagi, magiVideo, readMagi, submitMagi, type MagiRequest, type MagiStatus } from './magi2'

const labels = { cancelling:'正在取消',cancelled:'已取消',running: '生成中', done: '已完成', failed: '生成失败' }
const randomSeed = () => crypto.getRandomValues(new Uint32Array(1))[0] & 0x7fffffff

export function MagiPanel({ active: open }: { active: boolean }) {
  const oldKey = 'tela-studio:professional:magi2:speed-v1'
  const draftKey = 'tela-studio:professional:magi2:quality-v132'
  const [saved] = useState(() => readLocalJson(draftKey, { ...readLocalJson(oldKey,{prompt:'',seed:''}),parameters:magiDefaults }))
  const [parameters, setParameters] = useState(() => {
    const values = saved.parameters
    if (!values || parameterError(values) || ![12.5,20,25].includes(values.fps) || typeof values.spark !== 'boolean') return magiDefaults
    return restoreProfile(values)
  })
  const [checked, setChecked] = useState(false)
  const [status, setStatus] = useState<MagiStatus | null>(null)
  const [offline, setOffline] = useState(false)
  const [working, setWorking] = useState(false)
  const [prompt, setPrompt] = useState(typeof saved.prompt === 'string' ? saved.prompt.slice(0,1200) : '')
  const [optimizing, setOptimizing] = useState(false)
  const [language, setLanguage] = useState('zh')
  const [draft, setDraft] = useState<string>()
  const [previous, setPrevious] = useState<string>()
  const [seed, setSeed] = useState(typeof saved.seed === 'string' ? saved.seed.slice(0,10) : '')
  useEffect(() => {
    if (open) writeLocalJson(draftKey, {prompt,seed,parameters})
  }, [open, prompt,seed,parameters])
  const [selected, setSelected] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveNotice, setSaveNotice] = useState('')
  const [notice, setNotice] = useState('')
  const [unconfirmed, setUnconfirmed] = useState<MagiRequest>()
  const revision = useRef(0)
  const queued = useQueue(countQueue)
  const engineBusy = useStudioStore(s => !!(s.engine?.gpuBusy || s.engine?.activeJobs))
  const settings = status && !status.adjustable ? {...magiDefaults,spark:false} : parameters
  const [mode,setMode]=useState<Mode>('文生视频')
  const [assets,setAssets]=useState<Asset[]>([])
  const problem = (status?.adjustable && !status.speed && settings.dmd2 ? '当前云端不支持快速预览，请选择标准质量。' : '') || parameterError(settings) || mediaProblem(mode,assets,status?.media??[],prompt)
  const blocked = !!problem || optimizing || draft !== undefined || !status?.ready || offline || working || status?.busy || !!queued || engineBusy
  const [stopping,setStopping]=useState(false)
  const jobs = status?.jobs ?? []
  const running=jobs.find(j=>j.state==='running'||j.state==='cancelling')
  const current = jobs.find(job => job.id === selected) ?? jobs[0]

  const refresh = useCallback(async () => {
    const id = ++revision.current
    try {
      const next = await readMagi()
      if (revision.current !== id) return
      if (next) {
        setStatus(next)
        setOffline(false)
        const found = unconfirmed && next.jobs.find(job => job.request === unconfirmed.request)
        if (found) {
          setSelected(found.id)
          setUnconfirmed(undefined)
          setNotice('')
        }
      } else {
        setOffline(true)
        setStatus(null)
      }
    } catch {
      if (revision.current === id) setOffline(true)
    } finally { if (revision.current === id) setChecked(true) }
  }, [unconfirmed])

  useEffect(() => {
    if (working || !open) return
    let timer: number | undefined
    let active = true
    async function poll() {
      await refresh()
      if (active) timer = window.setTimeout(() => void poll(), status?.busy || unconfirmed ? 1200 : 15000)
    }
    void poll()
    return () => { active = false; ++revision.current; clearTimeout(timer) }
  }, [refresh, working, status?.busy, open, unconfirmed])

  async function stop(){
    if(!running||stopping||running.state!=='running')return
    setStopping(true)
    setNotice('')
    try{await cancelMagi(running)}
    catch(e){setNotice(e instanceof Error?e.message:'未确认取消，请刷新。')}
    finally{await refresh();setStopping(false)}
  }

  async function saveVideo() {
    if (!current || current.state !== 'done' || saving) return
    setSaving(true)
    setSaveNotice('')
    try {
      const name = await downloadMagi(current)
      setSaveNotice('已发起下载，请在下载目录确认文件 ' + name)
    } catch {
      setSaveNotice('下载失败。请保留当前连接，核对成片后重试。')
    } finally { setSaving(false) }
  }

  function editPrompt(value: string) {
    setPrompt(value)
    setDraft(undefined)
    setUnconfirmed(undefined)
    setNotice('')
    setPrevious(undefined)
  }

  async function optimize() {
    if (!prompt.trim() || working || optimizing || unconfirmed || draft !== undefined) return
    setOptimizing(true)
    setNotice('')
    try {
      // Native call only. A 1.0.2 cloud host would route an unknown kind to H3.
      const result = await invoke<{ text: string }>('optimize_prompt', {
        prompt: prompt.trim(), kind: 'magi2', action: 'polish', language, magiFrame: [settings.width, settings.height, settings.seconds]
      })
      const refs=(s:string)=>Array.from(new Set(s.match(/@(Image|Video|Audio)\d+/gi)??[])).sort().join()
      if(refs(result.text)!==refs(prompt))throw new Error('优化结果改变了素材引用，已保留原文。')
      setDraft(result.text)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setOptimizing(false)
    }
  }

  async function submit() {
    if (blocked || !prompt.trim()) return
    if (seed && (!/^\d+$/.test(seed) || Number(seed) > 2147483647)) {
      setNotice('种子应为 0 到 2147483647 之间的整数。')
      return
    }
    const request:MagiRequest = unconfirmed ?? {
      ...(status?.adjustable ? {settings:{...settings,dmd2:status.speed?settings.dmd2:undefined,attention:status.attentionVersion===1?settings.attention:undefined}} : {}),
      prompt: prompt.trim(), seed: seed ? Number(seed) : randomSeed(),
      request: crypto.randomUUID().replaceAll('-', '')
    }
    ++revision.current
    setWorking(true)
    setNotice('')
    try {
      if (!unconfirmed && assets.length) {
        try { request.media=await encodeAssets(assets) }
        catch { throw new MagiRejection('素材读取失败，请重新选择。') }
      }
      const job = await submitMagi(request)
      setUnconfirmed(undefined)
      setSelected(job.id)
      setStatus({ attentionVersion:status?.attentionVersion,speed:status?.speed,cancel:status?.cancel,media:status?.media??[], adjustable: status?.adjustable === true, ready: true, busy: job.state === 'running'||job.state==='cancelling', jobs: [job, ...jobs.filter(j => j.id !== job.id)] })
    } catch (error) {
      setUnconfirmed(error instanceof MagiRejection ? undefined : request)
      setNotice(error instanceof Error && error.name === 'Error' ? error.message : '提交结果未确认，请先核对任务。用原请求重试可避免重复生成。')
    } finally { setWorking(false) }
  }

  if (!open) return null
  return <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 overflow-auto lg:grid-cols-[430px_1fr]">
          <form className="flex min-w-0 flex-col gap-4 border-r border-[var(--studio-border)] bg-[var(--studio-surface)] p-5 lg:overflow-y-auto" onSubmit={e => { e.preventDefault(); void submit() }}>
            <div className="flex items-center justify-between gap-2"><strong>MAGI-2 · V13 · W4A8</strong>
              <span className="text-xs text-muted-foreground">{!canProbeMagi() ? '未连接仙宫云' : !checked ? '正在检测…' : offline || !status?.ready ? '模型未就绪' : status.busy ? '生成中' : '云端已就绪'}</span>
            </div>
            {(!status?.ready || offline) && <p className="rounded-lg bg-blue-500/5 p-3 text-sm" role="status">
              {!canProbeMagi() ? '可先编辑提示词和参数。请通过右上角云端算力连接已部署 MAGI-2 的仙宫云实例。' : !checked ? '正在读取模型和参数…' : '当前实例未返回可用的 MAGI-2 服务。请确认已连接私有 48G 实例，或点击刷新。'}
            </p>}
            <MagiMedia mode={mode} list={assets} prompt={prompt} disabled={working||optimizing||!!unconfirmed||draft!==undefined}
              change={(m,l,p)=>{setMode(m);setAssets(l);editPrompt(p)}}/>
            <label className="grid gap-2 text-sm">画面与动作
              <textarea className="min-h-32 resize-y rounded-md border border-[var(--studio-border)] bg-[var(--studio-surface-2)] p-3 text-sm" required
                placeholder="清晨的湖面上，一只白色纸船缓缓漂过，镜头贴近水面跟随。"
                disabled={working || optimizing || draft !== undefined} maxLength={1200} value={prompt} onChange={e => editPrompt(e.target.value)} />
            </label>
            <div className="flex items-center gap-2">
              <Button type="button" variant="secondary" size="sm" onClick={() => void optimize()}
                disabled={!!problem || !prompt.trim() || optimizing || working || !!unconfirmed || draft !== undefined}>
                {optimizing ? <Loader2 className="size-4 animate-spin" /> : <WandSparkles className="size-4" />}
                {optimizing ? '本机优化中…' : 'AI 优化'}
              </Button>
              <select aria-label="MAGI-2 提示词语言" className="rounded-md border bg-background px-2 py-1 text-xs"
                disabled={optimizing || working || draft !== undefined} value={language} onChange={e => setLanguage(e.target.value)}>
                <option value="zh">简体中文</option><option value="en">English</option>
              </select>
              <span className="ml-auto text-xs text-muted-foreground">{prompt.length}/1200</span>
            </div>
            <p className="text-xs text-muted-foreground">本机 Qwen 优化 · 约 {settings.seconds} 秒，{settings.width}×{settings.height}。请核对对白和画面文字。</p>
            {draft !== undefined && <div className="grid gap-2 rounded-lg border border-blue-500/30 bg-blue-500/5 p-3">
              <label className="grid gap-2 text-sm">优化结果 · 可编辑
                <textarea className="min-h-32 rounded-md border bg-background p-2 text-sm"
                  value={draft} maxLength={1200} onChange={e => setDraft(e.target.value)} />
              </label>
              <div className="flex gap-2">
                <Button type="button" size="sm" disabled={!draft.trim()}
                  onClick={() => { editPrompt(draft.trim()); setPrevious(prompt) }}>采用结果</Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(undefined)}>保留原文</Button>
              </div>
            </div>}
            {previous !== undefined && draft === undefined && <Button type="button" size="sm" variant="ghost"
              disabled={optimizing || working || !!unconfirmed} onClick={() => editPrompt(previous)}>恢复优化前原文</Button>}
            {status && !status.adjustable ?
              <p className="rounded-lg bg-amber-500/10 p-3 text-sm">旧版服务仅支持 896×512、约 2 秒、25 fps、16 步。可修改提示词与种子。</p> :
              <MagiParameters value={settings} locked={working || optimizing || draft !== undefined} change={next => {setParameters(next); setUnconfirmed(undefined); setNotice('')}} />}
            {problem && <p role="alert" className="text-xs text-red-500">{problem}</p>}
            <label className="grid gap-2 text-sm">种子
              <Input inputMode="numeric" maxLength={10} placeholder="留空随机生成" disabled={working} value={seed}
                onChange={e => { setSeed(e.target.value); setUnconfirmed(undefined); setNotice('') }} />
            </label>
            <p className="text-xs leading-5 text-muted-foreground">仅限个人非商业用途。请留出至少 44 GiB 空闲显存，生成期间请勿运行其他任务。</p>
            <Button type="submit" disabled={blocked || !prompt.trim()}>
              {working ? '正在提交…' : !status?.ready || offline ? '等待云端就绪' : status?.busy || queued || engineBusy ? '等待当前任务结束' : unconfirmed ? '重试原请求' : '生成视频'}
            </Button>
            {notice && <p className="break-all text-sm text-red-500" role="alert">{notice}</p>}
          </form>
          <section className="flex min-w-0 flex-col gap-4 p-6 lg:overflow-y-auto">
            <div className="flex items-center justify-between font-semibold">成果预览
              <Button variant="ghost" size="sm" disabled={working} onClick={() => void refresh()}><RefreshCw className="size-3.5" />刷新</Button>
            </div>
            {running&&<RenderProgress state={running.state} progress={running.progress} started={running.started*1000}
              canStop={!!status?.cancel&&!offline} stopping={stopping||running.state==='cancelling'} stop={()=>void stop()} />}
            {current?.state === 'done' ?
              <>
                <video key={current.id} controls controlsList="nodownload" preload="metadata" className="max-h-[52vh] w-full rounded-xl bg-black" src={magiVideo(current)} />
                <Button type="button" variant="secondary" size="sm" disabled={saving || offline} onClick={() => void saveVideo()}>
                  {saving ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}
                  {saving ? '正在下载…' : '下载成片到本机'}
                </Button>
              </> :
              <div className="flex aspect-video flex-col items-center justify-center rounded-lg bg-[var(--studio-surface-2)] text-sm text-muted-foreground" role="status">
                <Clapperboard className="mb-3 size-8" />
                {!current ? '成片将在这里预览' : current.state === 'failed' ? '生成失败，请检查云端模型和显存。' : current.state === 'cancelled' ? '已取消生成，可调整参数后重新提交。' : current.state === 'cancelling' ? '正在释放显存…' : '正在云端生成…'}
              </div>}
            <p role="status" className="break-all text-xs leading-5 text-muted-foreground">
              {saveNotice || '切换算力或断开连接前，请先下载需要保留的成片。'}
            </p>
            {current?.progress?.kernels && <p className="text-xs text-muted-foreground">实测层调用 · 原版 {current.progress.kernels[0]} · SAGE {current.progress.kernels[1]} · SOL {current.progress.kernels[2]}</p>}
            {current?.finished && <p className="text-xs text-muted-foreground">{labels[current.state]} · 用时 {Math.floor((current.finished-current.started)/60)} 分 {(current.finished-current.started)%60} 秒</p>}
            {current?.settings && !working && !unconfirmed && !parameterError(current.settings) &&
              <Button type="button" variant="secondary" size="sm" onClick={()=>{setParameters(restoreProfile(current.settings!));setSeed(String(current.seed));setNotice('已按当前两档匹配参数并复用种子，素材需单独选择。')}}>复用参数和种子</Button>}
            {current?.settings && <p className="text-xs text-muted-foreground">{current.settings.width}×{current.settings.height} · {current.settings.seconds} 秒 · {current.settings.fps} fps · {current.settings.steps} 步 {current.settings.dmd2?'· DMD2':''} · {current.settings.spark?'Spark':current.settings.attention||'native'} · 种子 {current.seed}</p>}
            <h3 className="text-sm font-semibold">本次会话 · {jobs.length} 个任务</h3>
            <div className="max-h-40 space-y-1 overflow-y-auto">
              {jobs.map(job => <button key={job.id} type="button" onClick={() => setSelected(job.id)} aria-pressed={job.id === current?.id}
                className="flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-2 text-xs hover:bg-blue-500/5 aria-pressed:bg-blue-500/10">
                <span>{new Date(job.started * 1000).toLocaleTimeString()} · 种子 {job.seed}</span><span>{labels[job.state]}</span>
              </button>)}
            </div>
          </section>
        </div>
}
