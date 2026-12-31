// One dispatcher per workspace. No React component owns a running request.
import { create } from 'zustand'
import { queueFiles } from '@/shared/lib/queueFiles'
import { studioKey } from '@/shared/lib/compute'
import { isTauriRuntime, recoverSubmission, telaApi } from '@/shared/lib/telaBridge'
import type {
  DirectorProject, JobProgressEvent, QuickImageRequest, QuickOutputItem,
  QuickUpscaleOptions, QuickVideoRequest, WorkshopImageRequest, WorkshopImageResponse
} from '@/shared/types/director'

export type ToolRequest = {
  kind: 'refmod' | 'facefix' | 'inpaint' | 'dub'
  canvas?: string; mask?: string; refs?: string[]; prompt?: string; seed?: number
  steps?: number; feather?: number; grow?: number; denoise?: number; invert?: boolean
  name?: string; description?: string; retention?: number; concept?: string; dtype?: string
  frames?: number; maxSeconds?: number; size?: number
}
export type Work =
  | { kind: 'refmod' | 'facefix' | 'inpaint' | 'dub'; request: ToolRequest }
  | { kind: 'image'; request: QuickImageRequest }
  | { kind: 'video'; request: QuickVideoRequest }
  | { kind: 'upscale'; source: string; engine: string; options: QuickUpscaleOptions }
  | { kind: 'workshop'; request: WorkshopImageRequest }
  | { kind: 'shot'; snapshot: DirectorProject }
  | { kind: 'take'; takeId: string; engine: string }

export interface Submission {
  title: string
  detail: string
  projectId?: string
  projectName?: string
  shotId?: string
  work: Work
}
export type Phase = 'waiting' | 'running' | 'done' | 'cancelled' | 'failed' | 'unknown'
export interface Row extends Omit<Submission, 'work'> {
  id: string
  kind: Work['kind']
  work?: Work
  phase: Phase
  created: number
  started?: number
  ended?: number
  error?: string
  outputId?: string
  requestId?: string
}
interface Queue {
  rows: Row[]
  paused: boolean
  stopping: boolean
  problem: string
  tool?: { id: string; request: ToolRequest; item?: QuickOutputItem; cardName?: string }
  quick?: { id: string; kind: Work['kind']; item: QuickOutputItem }
  workshop?: { id: string; item: WorkshopImageResponse }
  focus?: string
}
type Notice = (kind: 'info' | 'success' | 'error', message: string) => void
type Hooks = { notice: Notice; finished: (row: Row, project?: DirectorProject) => void }
export const useQueue = create<Queue>(() => ({ rows: [], paused: false, stopping: false, problem: '' }))
const get = useQueue.getState
const patch = useQueue.setState
export const pending = (r: Row) => r.phase === 'running' || r.phase === 'waiting'
export const countQueue = (s: Queue) => s.rows.filter(pending).length
export const current = (s: Queue) => s.rows.find(r => r.phase === 'running')
export const labels = { refmod: 'RefMod 角色卡', facefix: '脸部修复', inpaint: '局部重绘', dub: '视频配音', image: '图片', video: '视频', upscale: '高清放大', workshop: '工作坊图片', shot: '分镜视频', take: '分镜放大' }
export const liveFor = (r: Row | undefined, jobs: Record<string, JobProgressEvent>) => {
  if (!r) return
  const job = jobs[r.kind === 'workshop' ? 'workshop' : r.shotId || 'quick_lab']
  if (job && (!r.projectId || job.projectId === r.projectId) &&
      ['queued', 'in_progress', 'saving'].includes(job.status)) return job
}
// A user can remove a reference from the editor while an older snapshot still needs it.
useQueue.subscribe((next, prev) => {
  if (next.rows === prev.rows) return
  queueFiles.track(next.rows.filter(pending).map(r => r.work))
})
export function removesQueuedShot(from: DirectorProject, to: DirectorProject) {
  return get().rows.some(r => pending(r) && r.projectId === from.id && r.shotId &&
    from.shots.some(s => s.id === r.shotId) && !to.shots.some(s => s.id === r.shotId))
}
let key = ''
let hooks: Hooks
let dispatching = false
let stopRequest: Promise<void> | undefined
// One key per complete click, not per row. Preserve deliberate repetitions inside a batch.
const clicks = new Map<string, number>()
const queueCommands: Record<Work['kind'], string> = {
  video: 'quick_run_video', image: 'quick_run_image', upscale: 'quick_upscale_video',
  shot: 'run_director_shot', take: 'upscale_shot_take', workshop: 'generate_workshop_image',
  refmod: 'run_creative_tool', facefix: 'run_creative_tool', inpaint: 'run_creative_tool', dub: 'run_creative_tool'
}
const newId = () => crypto.randomUUID?.() ??
  Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('')

// Persist before dispatch. Keep only summaries of finished jobs and never store
// a transport, signed preview URL, account configuration, or credentials.
function commit(rows: Row[], paused = get().paused) {
  const ended = rows.filter(r => !pending(r)).sort((a,b) => (b.ended || 0) - (a.ended || 0))
  const trimmed = [...rows.filter(pending), ...ended.slice(0, 60)]
  try {
    localStorage.setItem(key, JSON.stringify(trimmed))
    patch({ rows: trimmed, paused })
    return true
  } catch {
    const problem = '队列保存失败，已暂停派发。请检查本机存储空间后重新打开软件。'
    patch({ problem, paused: true })
    hooks.notice('error', problem)
    return false
  }
}

export async function initQueue(root: string, callbacks: Hooks) {
  if (key) return
  hooks = callbacks
  key = studioKey('tela:queue:v1:' + root.toLowerCase())
  if (navigator.locks) {
    const owner = await new Promise<boolean>(resolve => {
      void navigator.locks.request(key, { ifAvailable: true }, lock => {
        resolve(!!lock)
        if (lock) return new Promise<void>(() => {}) // Released when the WebView closes.
      }).catch(() => resolve(false))
    })
    if (!owner) {
      patch({ problem: '另一个窗口正在管理此队列。请在原窗口提交，或关闭原窗口后重新打开。' })
      return
    }
  }
  try {
    const rows: Row[] = JSON.parse(localStorage.getItem(key) || '[]')
    if (!Array.isArray(rows) || rows.some(r => !r || !r.id || !Object.hasOwn(labels, r.kind) ||
        (r.phase === 'waiting' && (r.requestId != null || r.kind !== r.work?.kind))) ||
        new Set(rows.map(r => r.id)).size !== rows.length) throw new Error('invalid queue')
    // A serialized Web request is a receipt, never permission to POST it again.
    // Only reattach the latest in-flight job from this exact workspace.
    const receipt = isTauriRuntime() ? undefined :
      rows.find(r => r.phase === 'running' && r.requestId) ??
      rows.find(r => r.phase === 'unknown' && r.requestId)
    const restored = rows.map((r): Row => {
      if (r === receipt) return { ...r, phase: 'running', ended: undefined, error: undefined }
      if (r.phase !== 'running') return r
      return { ...r, phase: 'unknown', ended: Date.now(), work: undefined,
        error: '上次退出时仍在执行。请核对生成历史和原项目，确认没有结果后再手动提交。' }
    })
    const waiting = restored.some(r => r.phase === 'waiting')
    if (!commit(restored, waiting)) return
    if (receipt) void drain(restored[rows.indexOf(receipt)])
    if (waiting || receipt || rows.some(r => r.phase === 'running')) {
      hooks.notice('info', '已恢复任务记录。请在「任务队列」核对上次进度，等待任务可手动继续。')
    }
  } catch {
    patch({ problem: '无法读取上次队列，已保留原记录并暂停提交。' })
  }
}

export function enqueue(list: Submission[]) {
  if (!list.length) return
  if (!key || get().problem) {
    hooks?.notice('error', get().problem || '队列尚未就绪，请稍候再试')
    return
  }
  const sig = JSON.stringify(list)
  const now = Date.now()
  for (const [click, when] of clicks) {
    if (now < when || now - when >= 850) clicks.delete(click)
  }
  if (clicks.has(sig)) {
    hooks.notice('info', '任务已提交，已忽略重复点击')
    return
  }
  const additions: Row[] = (JSON.parse(sig) as Submission[]).map(item => ({
    ...item, id: newId(), kind: item.work.kind, created: now, phase: 'waiting'
  }))
  if (!commit([...get().rows, ...additions])) return
  clicks.set(sig, now)
  hooks.notice('info', (list.length > 1 ? list.length + ' 个任务' : labels[additions[0].kind]) +
    '已加入队列' + (get().paused ? '，请点击「继续队列」' : ''))
  void drain()
  return additions[0].id
}

export function retryFailed(id: string) {
  const r = get().rows.find(x => x.id === id && x.phase === 'failed')
  if (r?.work) return enqueue([{ title:r.title,detail:r.detail,projectId:r.projectId,projectName:r.projectName,shotId:r.shotId,work:r.work }])
}
export function toggleQueue() {
  if (get().problem) return
  patch({ paused: !get().paused })
  void drain()
}
export function clearEnded() { if (!get().problem) commit(get().rows.filter(pending)) }
export function cancelWaiting(id: string) {
  if (get().problem) return
  commit(get().rows.map(r => r.id === id && r.phase === 'waiting'
    ? { ...r, phase: 'cancelled', work: undefined, ended: Date.now() } : r))
}
export async function stopCurrent(id: string) {
  if (get().stopping || current(get())?.id !== id) return
  patch({ stopping: true })
  stopRequest = telaApi.cancelRenderJobs().catch(e => {
    patch({ stopping: false })
    hooks.notice('error', String(e))
  })
  await stopRequest
}

export function shotSnapshot(p: DirectorProject, shotId: string): DirectorProject {
  const shot = p.shots.find(s => s.id === shotId)
  if (!shot) throw new Error('该分镜已删除')
  const take = shot.takes.find(t => t.id === shot.activeTakeId) || shot.takes[0]
  return { ...p, audioTracks: [], shots: [{ ...shot, takes: take ? [take] : [] }] }
}
function instructions(p: DirectorProject) {
  return JSON.stringify([p.canvas, p.pipeline, p.shared, p.sourceTimeline, p.syncToAudio,
    { ...p.shots[0], takes: [], activeTakeId: null, selectedForRun: false, trimStartSec: 0, trimEndSec: 0 }])
}
async function execute(r: Row) {
  const w = r.work!
  if (w.kind === 'shot') {
    if (!isTauriRuntime()) {
      // Older remote services load shots by ID, so never send an edited shot by mistake.
      const live = await telaApi.getProject(r.projectId!)
      if (instructions(shotSnapshot(live, r.shotId!)) !== instructions(w.snapshot))
        throw new Error('排队期间云端分镜参数已修改，请检查后重新提交。')
    }
    return { project: await telaApi.runDirectorShot(r.projectId!, r.shotId!, isTauriRuntime() ? w.snapshot : undefined, r.requestId) }
  }
  if (w.kind === 'take') {
    return { project: await telaApi.upscaleShotTake(r.projectId!, r.shotId!, w.takeId, w.engine, r.requestId) }
  }
  if (w.kind === 'workshop') {
    const item = await telaApi.generateWorkshopImage(w.request, r.requestId)
    patch({ workshop: { id: r.id, item } })
    return {}
  }
  if (w.kind !== 'video' && w.kind !== 'image' && w.kind !== 'upscale') {
    const made = await telaApi.runCreativeTool(w.request, r.requestId)
    if ('cardName' in made) {
      patch({tool: { id: r.id, request: w.request, cardName: made.cardName }})
      return {}
    }
    patch({tool:{id:r.id, request:w.request, item:made}})
    return {outputId:made.id}
  }
  const item = w.kind === 'video' ? await telaApi.quickRunVideo(w.request, r.requestId)
    : w.kind === 'image' ? await telaApi.quickRunImage(w.request, r.requestId)
      : await telaApi.quickUpscaleVideo(w.source, w.engine, w.options, r.requestId)
  patch({ quick: { id: r.id, kind: w.kind, item } })
  return { outputId: item.id }
}
async function reattach(row: Row) {
  const result = await recoverSubmission<{ id?: string }>(row.requestId!, queueCommands[row.kind])
  // Refresh via the normal completion hook. Never overwrite a newly opened editor with an old project.
  return { outputId: row.kind === 'shot' || row.kind === 'take' || row.kind === 'workshop' ? undefined : result?.id }
}
async function drain(receipt?: Row) {
  if (dispatching) return
  dispatching = true
  try {
    while ((receipt || !get().paused) && !get().problem) {
      const next = receipt ?? get().rows.find(r => r.phase === 'waiting')
      if (!next) break
      const resuming = !!receipt
      const row: Row = receipt ?? { ...next, phase: 'running', started: Date.now(),
        requestId: isTauriRuntime() ? undefined : newId() }
      receipt = undefined
      const replace = (item: Row) => get().rows.map(r => r.id === item.id ? item : r)
      if (!commit(replace(row))) break
      let result: { outputId?: string; project?: DirectorProject } = {}
      let phase: Phase = 'done'
      let error: string | undefined
      try {
        result = resuming ? await reattach(row) : await execute(row)
      } catch (e) {
        const msg = String(e).replace(/^Error: /, '')
        const uncertain = !isTauriRuntime() && /未确认|无法确认|状态已丢失|登录状态已失效|网络|连接|超时|找不到任务|已过期|Failed to fetch|NetworkError|502|503|504/i.test(msg)
        phase = uncertain ? 'unknown' : /已取消|取消任务|cancelled/i.test(msg) ? 'cancelled' : 'failed'
        if (phase !== 'cancelled') error = msg.slice(0, 460)
      }
      // A late cancellation response must not affect the next job.
      await stopRequest
      stopRequest = undefined
      patch({ stopping: false })
      const final: Row = { ...row, phase, error, outputId: result.outputId, work: phase === 'failed' ? row.work : undefined, ended: Date.now() }
      const rows = replace(final)
      if (!commit(rows, get().paused || phase === 'unknown')) patch({ rows })
      hooks.finished(final, result.project)
      if (error) hooks.notice('error', labels[row.kind] + ' · ' + error)
      else if (phase === 'done') hooks.notice('success', (row.projectName || '快速创作') + ' · ' + labels[row.kind] + '已完成')
    }
  } finally {
    dispatching = false
  }
}
