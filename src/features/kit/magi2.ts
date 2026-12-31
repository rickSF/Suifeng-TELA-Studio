import { magiProfiles } from './magiProfiles'
import { cloudAddress, computeBase, isCloud, isXgcClient, managedChenyu, serviceFetch } from '@/shared/lib/compute'

export type MagiSettings = {
  dmd2?:boolean; attention?:'native'|'sage'|'sol'|'hybrid'
  width: number; height: number; seconds: number; fps: number; steps: number
  shift: number; audioShift: number; spark: boolean
}
export const magiDefaults: MagiSettings = {
  width: 896, height: 512, seconds: 2, shift: 7, audioShift: 3, ...magiProfiles.standard
}
export type MagiJob = {
  settings?: MagiSettings
  id: string
  request: string
  state: 'running' | 'done' | 'failed' | 'cancelling' | 'cancelled'
  progress?:{kernels?:number[]|null;stage:string;step:number;steps:number;elapsed:number;eta:number|null}
  seed: number
  started: number
  finished: number | null
}
export type MagiStatus = { attentionVersion?:number; speed?:boolean; cancel?:boolean; media:string[]; adjustable: boolean; ready: boolean; busy: boolean; jobs: MagiJob[] }
export type MagiRequest = { media?:{kind:string,data:string}[]; settings?: MagiSettings; prompt: string; seed: number; request: string }

const jobId = /^[0-9a-f]{32}$/
const unavailable = '无法确认 MAGI-2 状态，请检查云端连接。'
const isJson = (r: Response) => /^application\/json(?:\s*;|$)/i.test(r.headers.get('content-type') ?? '')
let detected = false
let submitting = false
let downloading = false

export function canProbeMagi() {
  return isXgcClient() && isCloud() && !managedChenyu() &&
    /^https:\/\/[a-z0-9]{8,32}-80\.container\.x-gpu\.com$/.test(cloudAddress())
}

function validJob(value: unknown): value is MagiJob {
  if (!value || typeof value !== 'object') return false
  const row = value as MagiJob
  return typeof row.id === 'string' && jobId.test(row.id) &&
    typeof row.request === 'string' && jobId.test(row.request) &&
    ['running', 'done', 'failed','cancelling','cancelled'].includes(row.state) &&
    Number.isInteger(row.seed) && row.seed >= 0 && row.seed <= 2147483647 &&
    Number.isFinite(row.started) && (row.finished == null || Number.isFinite(row.finished))
}

export async function readMagi(): Promise<MagiStatus | null> {
  if (!canProbeMagi()) return null
  const r = await serviceFetch('/magi2/status', {
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8500)
  })
  // V12 may serve the SPA fallback for an unknown URL. Never execute its HTML.
  if (r.status === 404 || (r.ok && !isJson(r))) return null
  if (r.status !== 200 || !isJson(r)) throw new Error(unavailable)
  const body = await r.json()
  if (typeof body?.busy !== 'boolean' || !Array.isArray(body.jobs) || !body.jobs.every(validJob)) {
    throw new Error(unavailable)
  }
  detected = true
  return { attentionVersion:body.attentionVersion,speed:body.speedVersion===1,cancel:body.cancelVersion===1,media:Array.isArray(body.media)?body.media:[], adjustable: body.parameterVersion === 1, ready: body.ready === true, busy: body.busy || body.jobs.some((job: MagiJob) => job.state === 'running'), jobs: body.jobs }
}

export async function assertMagiIdle() {
  if (!canProbeMagi()) return
  let status: MagiStatus | null
  try { status = await readMagi() } catch { throw new Error(unavailable) }
  if (detected && !status) throw new Error(unavailable)
  if (downloading) throw new Error('MAGI-2 成片正在下载，请稍后再关机。')
  if (submitting || status?.busy) throw new Error('MAGI-2 还有任务，请等待任务结束后再关机。')
}

export function magiVideo(job: MagiJob) {
  if (!canProbeMagi() || job.state !== 'done' || !validJob(job)) return undefined
  return computeBase() + '/magi2/video/' + job.id
}

export class MagiRejection extends Error {}

export async function submitMagi(request: MagiRequest) {
  if (!canProbeMagi() || !detected || submitting) throw new Error(unavailable)
  submitting = true
  try {
    const r = await serviceFetch('/magi2/render', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request), cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(120000)
    })
    if (r.status === 413) throw new MagiRejection('素材过大或云端网关尚未升级。')
    if (r.status === 415) throw new MagiRejection('检查素材格式和时长。支持 PNG/JPEG/WebP、MP4、WAV/MP3/FLAC，音视频每段 2–30 秒，每类总计不超过 60 秒。')
    if (r.status === 503) throw new MagiRejection('MAGI-2 渲染服务尚未就绪。')
    if (r.status === 409) throw new MagiRejection('当前实例正在推理或显存不足，请等待其他任务结束。')
    if (r.status === 401 || r.status === 403) throw new MagiRejection('访问已过期，请重新连接仙宫云。')
    if (r.status === 422) throw new MagiRejection('输出参数不符合要求，请检查尺寸、帧率和采样设置，或恢复默认参数。')
    if (r.status === 400) throw new MagiRejection('请求格式不兼容。请刷新云端状态并检查提示词中的特殊字符。')
    if (r.status === 202 && isJson(r)) {
      const job = await r.json()
      if (validJob(job) && job.request === request.request && job.seed === request.seed) return job
    }
    throw new Error('未确认任务是否提交，请先查看任务列表。')
  } finally {
    submitting = false
  }
}

// Never hand the session-scoped loopback URL to the download manager. Only the
// verified MP4 blob and a fresh local filename leave this page.
export async function downloadMagi(job: MagiJob) {
  if (downloading || !magiVideo(job)) throw new Error(unavailable)
  downloading = true
  try {
    const response = await serviceFetch('/magi2/video/' + job.id, {
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(180000)
    })
    const bytes = Number(response.headers.get('content-length'))
    if (response.status !== 200 || !/^video\/mp4(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '') ||
        !Number.isSafeInteger(bytes) || bytes < 16 || bytes > 512 * 1024 * 1024) {
      await response.body?.cancel()
      throw new Error(unavailable)
    }
    const blob = await response.blob()
    if (blob.size !== bytes || await blob.slice(4, 8).text() !== 'ftyp') throw new Error(unavailable)
    const link = document.createElement('a')
    const url = URL.createObjectURL(blob)
    try {
      link.href = url
      link.download = 'MAGI-2-' + job.seed + '-' + crypto.randomUUID() + '.mp4'
      link.rel = 'noreferrer'
      link.hidden = true
      document.body.appendChild(link)
      link.click()
      return link.download
    } finally {
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 60000)
    }
  } finally {
    downloading = false
  }
}

export async function cancelMagi(job:MagiJob){
  if(!canProbeMagi()||!detected||!validJob(job)||job.state!=='running')throw new Error(unavailable)
  const r=await serviceFetch('/magi2/cancel/'+job.id,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',redirect:'error',signal:AbortSignal.timeout(10000)})
  if(!r.ok||!isJson(r))throw new Error(r.status===409?'任务已在收尾，请刷新状态。':'取消未确认，请检查云端连接。')
  const result=await r.json()
  if(!validJob(result)||result.id!==job.id||!['cancelling','cancelled'].includes(result.state))throw new Error(unavailable)
}
