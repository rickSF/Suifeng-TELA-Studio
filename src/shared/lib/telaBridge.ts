import { queueFiles } from '@/shared/lib/queueFiles'
import { computeBase, isCloud, isNativeHost, serviceFetch } from './compute'
// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
import { invoke as tauriInvoke } from '@tauri-apps/api/core'
import { listen as tauriListen, type UnlistenFn } from '@tauri-apps/api/event'
import { open as tauriOpen, save as tauriSave } from '@tauri-apps/plugin-dialog'
import { openUrl as tauriOpenUrl } from '@tauri-apps/plugin-opener'
import type {
  AppConfig,
  BootstrapInfo,
  CleanupCachesResult,
  DetectShotsResponse,
  DirectorProject,
  DirectorProjectSummary,
  DirectorSourceClip,
  DoctorReport,
  DownloadProgressEvent,
  EngineStatus,
  GenerationHistoryPage,
  GenerationHistoryQuery,
  GenerationRecord,
  HistoryAssetItem,
  ImportedMediaResponse,
  JobProgressEvent,
  LicenseBundle,
  McpAccessMode,
  McpStatus,
  ModelPackInfo,
  ModelsStorageSummary,
  ProbedAudioInfo,
  QuickImageRequest,
  QuickOutputItem,
  QuickUpscaleOptions,
  QuickVideoRequest,
  RefModInfo,
  ServerDirListing,
  StorageDiagnostics,
  WebAuthStatus,
  WebRuntimeState,
  WorkshopImageRequest,
  WorkshopImageResponse
} from '@/shared/types/director'

export interface KitTutorial {
  id: string
  title: string
  desc: string
  url: string
  tag: string
}

export interface StudioModelAsset {
  active?: boolean
  category: 'audio' | 'llm' | 'refmod' | 'other'
  kind: string
  name: string
  files: string[]
  bytes: number
  ready: boolean
  missing: string[]
  source: 'local' | 'shared' | 'workbench'
}

export interface KitStatus {
  modelAssets?: StudioModelAsset[]
  rootDir: string
  quarkUrl: string
  tutorials: KitTutorial[]
  audio: {
    runtime: boolean
    clone: boolean
    design?: boolean
    designDir?: string
    designRuntime?: boolean
    cloneModels?: StudioVoiceModel[]
    asr: boolean
    align: boolean
    ffmpeg: boolean
    cloneDir?: string
    asrDir?: string
    alignDir?: string
  }
  llamaReady: boolean
  h3Guides: boolean
  llamaServerPath: string | null
  llmModelPath: string | null
  llmMmprojPath: string | null
  llmModelName: string | null
  llmDir: string
}

export interface StudioVoiceModel {
  id: string
  family: string
  languages: string[]
  options: string[]
  referenceRequired: boolean
}

export interface StudioVoiceOptions {
  model?: string
  referenceText?: string
  language?: string
  emotionText?: string
  emotionVector?: number[]
  emotionAlpha?: number
  durationScale?: number
  seed?: number
  randomEmotion?: boolean
  style?: string
}

export interface StudioMediaRequest {
  action: 'clone' | 'asr' | 'design'
  instruction?: string
  seed?: number
  source: string
  text?: string
  clipStart?: number
  clipEnd?: number
  voice?: StudioVoiceOptions
}

export interface MvRequest {
  source: string
  idea: string
  title: string
  reference?: string
  sceneReference?: string
  actionReference?: string
  layout: '16:9' | '9:16' | '1:1'
  pace: number
}

export interface StudioMediaResult {
  instruction?: string
  seed?: number
  action: StudioMediaRequest['action'] | 'mv'
  createdAt: number
  file: string
  subtitle: string | null
  text: string
}

export type ImageRole = 'person' | 'scene' | 'action' | 'object'

export interface VideoPromptContext {
  durationSec: number
  fps: number
  first?: string | null
  last?: string | null
  refs: { kind: 'image' | 'audio' | 'video'; slot: number; path?: string; role?: ImageRole }[]
  common?: string
  mv?: boolean
  muted?: boolean
}

export interface ImagePromptContext {
  mode: 'generate' | 'edit' | 'facefix' | 'inpaint' | 'dub'
  source?: string | null
  refs: string[]
  mask?: string | null
  invert?: boolean
}

export interface PromptOptimizeRequest {
  video?: VideoPromptContext
  image?: ImagePromptContext
  prompt: string
  action?: 'expand' | 'polish' | 'translate'
  language?: 'en' | 'zh'
  kind?: 'video' | 'image' | 'ideogram'
}

export interface PromptOptimizeResponse {
  imageCount?: number
  text: string
  model: string
  elapsedMs: number
}

let mediaBaseUrl = ''
let mediaToken = ''

export function isTauriRuntime(): boolean {
  return isNativeHost() && !isCloud()
}

export function configureMediaServer(baseUrl: string, token: string) {
  mediaBaseUrl = computeBase() || baseUrl
  mediaToken = token
}

export function buildMediaUrl(relPath: string | null | undefined): string {
  if (!relPath || !mediaToken) return ''
  if (isTauriRuntime() && !mediaBaseUrl) return ''
  const norm = relPath.trim().replace(/\\/g, '/')
  return `${mediaBaseUrl}/media?token=${encodeURIComponent(mediaToken)}&path=${encodeURIComponent(norm)}`
}

/**
 * 构造轻量缩略图地址（列表/历史网格/素材缩略图优先使用，点击详情与审片舞台时再用 buildMediaUrl 加载原图）：
 * - 若已有服务端落盘缩略图 `thumbRelPath`，直接返回该文件 URL
 * - 否则走 `/media?thumb=1&w=<maxWidth>` 按需生成并缓存轻量 JPEG 缩略图
 */
export function buildThumbUrl(
  relPath: string | null | undefined,
  thumbRelPath?: string | null,
  maxWidth = 480
): string {
  if (thumbRelPath && thumbRelPath.trim()) {
    return buildMediaUrl(thumbRelPath)
  }
  const base = buildMediaUrl(relPath)
  if (!base) return ''
  const w = Math.max(120, Math.min(960, Math.round(maxWidth)))
  return `${base}&thumb=1&w=${w}`
}

/** 判断视频分辨率是否超出浏览器 H.264 硬件解码安全范围（如 4096×7168 等超分竖屏/8K 视频） */
export function needsBrowserCompatVideo(
  width?: number | null,
  height?: number | null
): boolean {
  if (!width || !height) return false
  return width > 3840 || height > 3840 || width * height > 3840 * 2304
}

/** 构造视频预览地址：超出浏览器解码上限时自动走服务端兼容预览代理，下载与导出仍使用原始无损文件 */
export function buildVideoPreviewUrl(
  relPath: string | null | undefined,
  width?: number | null,
  height?: number | null
): string {
  const base = buildMediaUrl(relPath)
  if (!base) return ''
  if (needsBrowserCompatVideo(width, height)) {
    return `${base}&compat=1`
  }
  return base
}

export function buildDownloadUrl(path: string | null | undefined): string {
  if (!path || !mediaToken) return ''
  const norm = path.trim()
  return `${mediaBaseUrl}/api/download?token=${encodeURIComponent(mediaToken)}&path=${encodeURIComponent(norm)}`
}

/** 将服务端返回的绝对或相对成片路径转为可在线播放的 /media URL */
export function buildMediaUrlFromExportPath(
  path: string | null | undefined,
  rootDir?: string | null
): string {
  if (!path) return ''
  const norm = path.trim().replace(/\\/g, '/')
  if (norm.startsWith('outputs/') || norm.startsWith('projects/')) {
    return buildMediaUrl(norm)
  }
  if (rootDir) {
    const cleanRoot = rootDir.trim().replace(/\\/g, '/').replace(/\/+$/, '')
    if (norm.startsWith(`${cleanRoot}/`)) {
      return buildMediaUrl(norm.slice(cleanRoot.length + 1))
    }
  }
  const idx = norm.indexOf('/outputs/')
  if (idx >= 0) return buildMediaUrl(norm.slice(idx + 1))
  const pidx = norm.indexOf('/projects/')
  if (pidx >= 0) return buildMediaUrl(norm.slice(pidx + 1))
  return ''
}

export function triggerBrowserDownload(path: string) {
  const url = buildDownloadUrl(path)
  if (!url) return
  const a = document.createElement('a')
  a.href = url
  a.download = ''
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
}

/** 跨 HTTPS / HTTP 剪贴板写入（无 HTTPS 安全上下文时自动降级为 textarea + execCommand） */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.left = '-9999px'
    ta.style.top = '0'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.focus()
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}

// 耗时可能超过反向代理 60 秒超时的长任务，WebUI 模式自动走异步任务队列（202 + SSE/轮询），杜绝 504
const LONG_RUNNING_WEB_CMDS = new Set([
  'run_director_shot',
  'run_director_batch',
  'upscale_shot_take',
  'generate_workshop_image',
  'export_project_movie',
  'export_project_pack',
  'import_project_pack',
  'create_refmod',
  'run_creative_tool',
  'quick_run_video',
  'quick_run_image',
  'quick_upscale_video',
  'download_model_pack',
  'download_model_file',
  'detect_video_scenes',
  'create_mv_project',
  'run_studio_media',
  'optimize_prompt'
])

interface WebTaskStatusPayload {
  taskId: string
  cmd?: string
  status: 'running' | 'succeeded' | 'failed'
  result?: unknown
  error?: string
}

function notifyAuthRequiredIfNeeded(resp: Response, parsed: unknown) {
  if (
    resp.status === 401 &&
    parsed &&
    typeof parsed === 'object' &&
    'code' in parsed &&
    (parsed as { code?: unknown }).code === 'AUTH_REQUIRED'
  ) {
    resetSseConnection()
    window.dispatchEvent(new CustomEvent(isCloud() ? 'studio-connect' : 'tela-auth-required'))
  }
}

async function awaitWebAsyncTask<T>(taskId: string, cmd: string): Promise<T> {
  ensureSseConnected()
  return new Promise<T>((resolve, reject) => {
    let settled = false
    let unlisten: UnlistenFn | null = null
    let firstPollTimer: ReturnType<typeof setTimeout> | null = null
    let pollTimer: ReturnType<typeof setInterval> | null = null

    const finish = (ok: boolean, val: unknown) => {
      if (settled) return
      settled = true
      if (firstPollTimer) clearTimeout(firstPollTimer)
      if (pollTimer) clearInterval(pollTimer)
      if (unlisten) unlisten()
      if (ok) resolve(val as T)
      else reject(new Error(typeof val === 'string' && val ? val : '任务执行失败'))
    }

    const matches = (p: WebTaskStatusPayload) => p?.taskId === taskId && p.cmd === cmd
    const handleTaskPayload = (p: WebTaskStatusPayload) => {
      // SSE is shared between jobs. Only the requested command and ID can settle this promise.
      if (!matches(p)) return
      if (p.status === 'succeeded') {
        finish(true, p.result ?? null)
      } else if (p.status === 'failed') {
        finish(false, p.error || '任务执行失败')
      }
    }

    let polling = false
    const pollOnce = async () => {
      if (settled || polling) return
      polling = true
      try {
        const resp = await serviceFetch(`/api/tasks/${encodeURIComponent(taskId)}`, {
          credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(7500)
        })
        if (resp.status === 401 && !settled) {
          resetSseConnection()
          window.dispatchEvent(new CustomEvent(isCloud() ? 'studio-connect' : 'tela-auth-required'))
          finish(false, '登录状态已失效，请重新连接并核对历史，避免重复提交。')
          return
        }
        if (resp.status === 404) {
          finish(false, '后台任务状态已丢失，请先查看生成历史或工程列表，避免重复提交。')
          return
        }
        if (!resp.ok) return
        const data = (await resp.json()) as WebTaskStatusPayload
        if (!matches(data) || !['running', 'succeeded', 'failed'].includes(data.status)) {
          finish(false, '无法确认返回的任务编号、命令或状态，请先核对生成历史。')
          return
        }
        handleTaskPayload(data)
      } catch {
        // transient network hiccup; keep polling until next tick
      } finally {
        polling = false
      }
    }

    void subscribeEvent<WebTaskStatusPayload>('tela://web-task-done', handleTaskPayload).then(
      (fn) => {
        if (settled) fn()
        else unlisten = fn
      }
    )

    // 立即小延迟后首轮兜底查询，防止极快任务在 SSE 订阅前已结束
    firstPollTimer = setTimeout(() => void pollOnce(), 350)
    pollTimer = setInterval(() => void pollOnce(), 2500)
  })
}

// A gateway can lose a 202 after acceptance. Only look up this ID, never replay a POST.
export async function recoverSubmission<T>(requestId: string, cmd: string): Promise<T> {
  if (typeof requestId !== 'string' || !/^(?:[0-9a-f]{32}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/.test(requestId)) {
    throw new Error('无法确认上一次的任务编号，请核对生成历史。')
  }
  const taskId = 'wt_' + requestId.replaceAll('-', '')
  const msg = `未确认提交结果。请先在「云端算力」和生成历史核对任务 ${requestId.slice(0, 8)}，避免重复提交。`
  let task: WebTaskStatusPayload
  try {
    const resp = await serviceFetch('/api/tasks/' + taskId, { cache: 'no-store', signal: AbortSignal.timeout(7500) })
    if (resp.status === 401) {
      resetSseConnection()
      window.dispatchEvent(new Event(isCloud() ? 'studio-connect' : 'tela-auth-required'))
    }
    if (!resp.ok) throw new Error(msg)
    task = await resp.json()
  } catch { throw new Error(msg) }
  if (task?.taskId !== taskId || task.cmd !== cmd) throw new Error(msg)
  if (task.status === 'succeeded') return (task.result ?? null) as T
  if (task.status === 'failed') throw new Error(task.error || '任务执行失败')
  if (task.status !== 'running') throw new Error(msg)
  return awaitWebAsyncTask<T>(taskId, cmd)
}

async function rpcInvoke<T>(cmd: string, args?: Record<string, unknown>, queuedId?: string): Promise<T> {
  if (isTauriRuntime()) {
    return tauriInvoke<T>(cmd, args)
  }
  const useAsync = LONG_RUNNING_WEB_CMDS.has(cmd)
  const requestId = useAsync ? (queuedId ?? (isCloud() ? crypto.randomUUID() : '')) : ''
  const url = useAsync
    ? `/api/invoke/${encodeURIComponent(cmd)}?async=1` + (requestId ? `&request_id=${requestId}` : '')
    : `/api/invoke/${encodeURIComponent(cmd)}`
  const body = JSON.stringify(args ?? {})
  let resp: Response
  let text: string
  try {
    resp = await serviceFetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body
    })
    text = await resp.text()
  } catch (error) {
    if (requestId) return recoverSubmission<T>(requestId, cmd)
    throw error
  }
  if (requestId && [502, 503, 504].includes(resp.status)) return recoverSubmission<T>(requestId, cmd)
  let parsed: unknown = null
  if (text) {
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = text
    }
  }
  notifyAuthRequiredIfNeeded(resp, parsed)
  if (!resp.ok) {
    const msg =
      parsed &&
      typeof parsed === 'object' &&
      'error' in parsed &&
      typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : typeof parsed === 'string' && parsed.trim()
          ? parsed
          : `请求失败 (${resp.status})`
    throw new Error(msg)
  }
  if (
    resp.status === 202 &&
    parsed &&
    typeof parsed === 'object' &&
    'taskId' in parsed &&
    typeof (parsed as { taskId?: unknown }).taskId === 'string'
  ) {
    const taskId = (parsed as { taskId: string }).taskId
    if (requestId && taskId !== 'wt_' + requestId.replaceAll('-', '')) {
      return recoverSubmission<T>(requestId, cmd)
    }
    return awaitWebAsyncTask<T>(taskId, cmd)
  }
  if (requestId && resp.status === 202) return recoverSubmission<T>(requestId, cmd)
  return parsed as T
}

// WebUI 共享 SSE 事件总线（单连接复用，断线自动重连）
type EventHandler = (payload: unknown) => void
let sharedEventSource: EventSource | null = null
let reconnectTimer: ReturnType<typeof setTimeout> | undefined
let reconnectDelay = 1000
const sseListeners = new Map<string, Set<EventHandler>>()

function ensureSseConnected() {
  if (typeof EventSource === 'undefined') return
  if (sharedEventSource) {
    if (sharedEventSource.readyState !== EventSource.CLOSED) return
    sharedEventSource.close()
    sharedEventSource = null
  }
  if (reconnectTimer) return
  const es = new EventSource(computeBase() + '/api/events')
  es.onopen = () => { reconnectDelay = 1000 }
  es.onerror = () => {
    if (sharedEventSource !== es || es.readyState !== EventSource.CLOSED) return
    sharedEventSource = null
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined
      if (sseListeners.size) ensureSseConnected()
    }, reconnectDelay)
    reconnectDelay = Math.min(15000, reconnectDelay * 2)
  }
  es.addEventListener('tela', (ev) => {
    if (sharedEventSource !== es) return
    try {
      const parsed = JSON.parse((ev as MessageEvent<string>).data) as {
        event?: string
        payload?: unknown
      }
      if (!parsed.event) return
      const set = sseListeners.get(parsed.event)
      if (set) {
        for (const fn of set) {
          fn(parsed.payload)
        }
      }
    } catch {
      // ignore malformed SSE chunk
    }
  })
  sharedEventSource = es
}

export function resetSseConnection() {
  clearTimeout(reconnectTimer)
  reconnectTimer = undefined
  reconnectDelay = 1000
  if (sharedEventSource) {
    sharedEventSource.close()
    sharedEventSource = null
  }
}

export function reconnectSseIfNeeded() {
  if (isTauriRuntime() || sseListeners.size === 0) return
  ensureSseConnected()
}

async function subscribeEvent<T>(eventName: string, cb: (payload: T) => void): Promise<UnlistenFn> {
  if (isTauriRuntime()) {
    return tauriListen<T>(eventName, (e) => cb(e.payload))
  }
  ensureSseConnected()
  const handler: EventHandler = (p) => cb(p as T)
  let set = sseListeners.get(eventName)
  if (!set) {
    set = new Set()
    sseListeners.set(eventName, set)
  }
  set.add(handler)
  return () => {
    const handlers = sseListeners.get(eventName)
    handlers?.delete(handler)
    if (!handlers?.size) sseListeners.delete(eventName)
  }
}

export async function uploadBrowserFiles(files: FileList | File[]): Promise<string[]> {
  const arr = Array.from(files)
  if (arr.length === 0) return []
  const form = new FormData()
  for (const f of arr) {
    form.append('file', f, f.name)
  }
  const resp = await serviceFetch('/api/upload', {
    method: 'POST',
    credentials: 'same-origin',
    body: form
  })
  const data = (await resp.json().catch(() => ({}))) as {
    paths?: string[]
    sizes?: number[]
    error?: string
    code?: string
  }
  notifyAuthRequiredIfNeeded(resp, data)
  if (!resp.ok) {
    throw new Error(data.error || `上传文件失败 (${resp.status})`)
  }
  if (isCloud() && (data.paths?.length !== arr.length || arr.some((f, i) => f.size !== data.sizes?.[i]))) {
    throw new Error('上传校验未通过，未提交生成。请重新选择文件。')
  }
  return Array.isArray(data.paths) ? data.paths : []
}

function pickAndUploadBrowserFiles(accept: string, multiple: boolean): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.multiple = multiple
    input.style.position = 'fixed'
    input.style.left = '-9999px'
    let settled = false
    let focusTimer: ReturnType<typeof setTimeout> | null = null
    const cleanup = () => {
      if (focusTimer) {
        clearTimeout(focusTimer)
        focusTimer = null
      }
      window.removeEventListener('focus', onWindowFocus)
      input.removeEventListener('cancel', onCancel)
      input.remove()
    }
    const onCancel = () => {
      if (settled) return
      settled = true
      cleanup()
      resolve([])
    }
    const onWindowFocus = () => {
      if (focusTimer) clearTimeout(focusTimer)
      focusTimer = setTimeout(() => {
        if (!settled && (!input.files || input.files.length === 0)) {
          settled = true
          cleanup()
          resolve([])
        }
      }, 900)
    }
    input.onchange = () => {
      if (settled) return
      settled = true
      const files = input.files ? Array.from(input.files) : []
      cleanup()
      if (files.length === 0) {
        resolve([])
        return
      }
      uploadBrowserFiles(files).then(resolve).catch(reject)
    }
    input.addEventListener('cancel', onCancel)
    window.addEventListener('focus', onWindowFocus)
    document.body.appendChild(input)
    input.click()
  })
}

export const telaApi = {
  getWebAuthStatus: async (): Promise<WebAuthStatus> => {
    if (isTauriRuntime() || isCloud()) {
      return { authRequired: false, authenticated: true }
    }
    const resp = await serviceFetch('/api/auth/status', { credentials: 'same-origin' })
    if (!resp.ok) return { authRequired: false, authenticated: true }
    return (await resp.json()) as WebAuthStatus
  },

  webAuthLogin: async (password: string): Promise<void> => {
    const resp = await serviceFetch('/api/auth/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password })
    })
    const data = (await resp.json().catch(() => ({}))) as { error?: string }
    if (!resp.ok) {
      throw new Error(data.error || '登录失败')
    }
    resetSseConnection()
    reconnectSseIfNeeded()
  },

  webAuthLogout: async (): Promise<void> => {
    await serviceFetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {})
    resetSseConnection()
  },

  getWebRuntimeState: async (): Promise<WebRuntimeState | null> => {
    if (isTauriRuntime()) return null
    try {
      const resp = await serviceFetch('/api/runtime-state', { credentials: 'same-origin' })
      if (!resp.ok) return null
      return (await resp.json()) as WebRuntimeState
    } catch {
      return null
    }
  },

  getBootstrapInfo: () => rpcInvoke<BootstrapInfo>('get_bootstrap_info'),
  runDoctor: () => rpcInvoke<DoctorReport>('run_doctor'),
  getConfig: () => rpcInvoke<AppConfig>('get_config'),
  saveConfig: (config: AppConfig) => rpcInvoke<AppConfig>('save_config', { config }),

  mcpGetStatus: () => rpcInvoke<McpStatus>('mcp_get_status'),
  mcpSetEnabled: (enabled: boolean) => rpcInvoke<McpStatus>('mcp_set_enabled', { enabled }),
  mcpSetPort: (port: number) => rpcInvoke<McpStatus>('mcp_set_port', { port }),
  mcpSetAccessMode: (accessMode: McpAccessMode) =>
    rpcInvoke<McpStatus>('mcp_set_access_mode', { accessMode }),
  mcpRegenerateToken: () => rpcInvoke<McpStatus>('mcp_regenerate_token'),

  engineStart: () => rpcInvoke<EngineStatus>('engine_start'),
  engineRestart: () => rpcInvoke<EngineStatus>('engine_restart'),
  engineStop: () => rpcInvoke<EngineStatus>('engine_stop'),
  engineStatus: () => rpcInvoke<EngineStatus>('engine_status'),
  engineFreeVram: () => rpcInvoke<EngineStatus>('engine_free_vram'),

  listProjects: () => rpcInvoke<DirectorProjectSummary[]>('list_projects'),
  getProject: (projectId: string) => rpcInvoke<DirectorProject>('get_project', { projectId }),
  createProject: (title?: string, template?: string, aspectRatio?: string) =>
    rpcInvoke<DirectorProject>('create_project', {
      title: title || null,
      template: template || null,
      aspectRatio: aspectRatio || null
    }),
  renameProject: (projectId: string, title: string) =>
    rpcInvoke<DirectorProjectSummary>('rename_project', { projectId, title }),
  duplicateProject: (projectId: string) =>
    rpcInvoke<DirectorProject>('duplicate_project', { projectId }),
  openProjectFolder: (projectId: string) => {
    if (!isTauriRuntime()) return Promise.resolve()
    return rpcInvoke<void>('open_project_folder', { projectId })
  },
  saveProject: (project: DirectorProject) => rpcInvoke<DirectorProject>('save_project', { project }),
  deleteProject: (projectId: string) => rpcInvoke<void>('delete_project', { projectId }),

  importProjectMedia: (projectId: string, sourcePath: string, kind: 'image' | 'video' | 'audio') =>
    rpcInvoke<ImportedMediaResponse>('import_project_media', { projectId, sourcePath, kind }),
  importProjectMediaFromRel: (
    projectId: string,
    sourceRelPath: string,
    kind: 'image' | 'video' | 'audio'
  ) =>
    rpcInvoke<ImportedMediaResponse>('import_project_media_from_rel', {
      projectId,
      sourceRelPath,
      kind
    }),
  probeProjectAudio: (relPath: string) =>
    rpcInvoke<ProbedAudioInfo>('probe_project_audio', { relPath }),
  importSourceClip: (projectId: string, sourcePath: string) =>
    rpcInvoke<DirectorSourceClip>('import_source_clip', { projectId, sourcePath }),
  importSourceClipFromRel: (projectId: string, sourceRelPath: string) =>
    rpcInvoke<DirectorSourceClip>('import_source_clip_from_rel', { projectId, sourceRelPath }),
  listHistoryAssets: (limit?: number) =>
    rpcInvoke<HistoryAssetItem[]>('list_history_assets', { limit: limit ?? 120 }),
  saveShotMaskPng: (projectId: string, pngBytes: number[]) =>
    rpcInvoke<string>('save_shot_mask_png', { projectId, pngBytes }),
  removeProjectFile: (projectId: string, relPath: string) =>
    queueFiles.uses(relPath) ? Promise.resolve() : rpcInvoke<void>('remove_project_file', { projectId, relPath }),
  deleteShotTake: (projectId: string, shotId: string, takeId: string) =>
    rpcInvoke<DirectorProject>('delete_shot_take', { projectId, shotId, takeId }),

  captureVideoFrame: (projectId: string, videoRelPath: string, timeSec: number) =>
    rpcInvoke<ImportedMediaResponse>('capture_video_frame', { projectId, videoRelPath, timeSec }),
  extractVideoAudio: (projectId: string, videoRelPath: string) =>
    rpcInvoke<ImportedMediaResponse>('extract_video_audio', { projectId, videoRelPath }),
  detectVideoScenes: (videoRelPath: string, threshold?: number, minSceneSec?: number) =>
    rpcInvoke<DetectShotsResponse>('detect_video_scenes', {
      videoRelPath,
      threshold: threshold ?? null,
      minSceneSec: minSceneSec ?? null
    }),

  exportProjectMovie: async (
    projectId: string,
    outPath?: string,
    scaleMode?: 'native' | 'canvas' | '1080p' | '2x' | 'upscale',
    muteAudio?: boolean,
    upscaler?: string | null
  ) => {
    const saved = await rpcInvoke<string>('export_project_movie', {
      projectId,
      outPath: outPath || null,
      scaleMode: scaleMode || null,
      muteAudio: muteAudio ?? false,
      upscaler: upscaler || null
    })
    if (!isTauriRuntime() && saved) {
      triggerBrowserDownload(saved)
    }
    return saved
  },
  exportProjectPack: async (projectId: string, outZipPath: string) => {
    const saved = await rpcInvoke<string>('export_project_pack', { projectId, outZipPath })
    if (!isTauriRuntime() && saved) {
      triggerBrowserDownload(saved)
    }
    return saved
  },
  importProjectPack: (zipPath: string) =>
    rpcInvoke<DirectorProject>('import_project_pack', { zipPath }),

  runDirectorShot: (projectId: string, shotId: string, snapshot?: DirectorProject, queuedId?: string) =>
    rpcInvoke<DirectorProject>('run_director_shot', { projectId, shotId, snapshot }, queuedId),
  runDirectorBatch: (projectId: string, shotIds: string[]) =>
    rpcInvoke<DirectorProject>('run_director_batch', { projectId, shotIds }),
  cancelRenderJobs: () => rpcInvoke<void>('cancel_render_jobs'),
  upscaleShotTake: (projectId: string, shotId: string, takeId: string, upscaler: string, queuedId?: string) =>
    rpcInvoke<DirectorProject>('upscale_shot_take', { projectId, shotId, takeId, upscaler }, queuedId),
  generateWorkshopImage: (request: WorkshopImageRequest, queuedId?: string) =>
    rpcInvoke<WorkshopImageResponse>('generate_workshop_image', { request }, queuedId),

  createRefmod: (name: string, refRelPaths: string[], description?: string) =>
    rpcInvoke<string>('create_refmod', { name, refRelPaths, description: description || null }),
  listRefmods: () => rpcInvoke<string[]>('list_refmods'),
  listRefmodInfos: () => rpcInvoke<RefModInfo[]>('list_refmod_infos'),
  setRefmodThumb: (name: string, sourceRelPath: string) =>
    rpcInvoke<RefModInfo>('set_refmod_thumb', { name, sourceRelPath }),
  deleteRefmod: (name: string) => rpcInvoke<void>('delete_refmod', { name }),

  listModelPacks: () => rpcInvoke<ModelPackInfo[]>('list_model_packs'),
  downloadModelPack: (packId: string) => rpcInvoke<void>('download_model_pack', { packId }),
  downloadModelFile: (packId: string, fileId: string) =>
    rpcInvoke<void>('download_model_file', { packId, fileId }),
  cancelModelDownload: (packId: string) => rpcInvoke<void>('cancel_model_download', { packId }),
  deleteModelFile: (destRel: string) => rpcInvoke<void>('delete_model_file', { destRel }),
  getModelsStorageSummary: () => rpcInvoke<ModelsStorageSummary>('get_models_storage_summary'),
  getStorageDiagnostics: () => rpcInvoke<StorageDiagnostics>('get_storage_diagnostics'),
  cleanupTempCaches: (stopEngineFirst = false) =>
    rpcInvoke<CleanupCachesResult>('cleanup_temp_caches', { stopEngineFirst }),
  browseServerDir: (path?: string) =>
    rpcInvoke<ServerDirListing>('browse_server_dir', { path: path || null }),
  readLicenseNotices: () => rpcInvoke<LicenseBundle>('read_license_notices'),
  openExternalUrl: async (url: string) => {
    if (isNativeHost()) {
      try {
        await tauriOpenUrl(url)
        return
      } catch {
        // fallback below
      }
    }
    window.open(url, '_blank', 'noopener,noreferrer')
  },

  onJobProgress: (cb: (ev: JobProgressEvent) => void): Promise<UnlistenFn> =>
    subscribeEvent<JobProgressEvent>('tela://job-progress', cb),
  onDownloadProgress: (cb: (ev: DownloadProgressEvent) => void): Promise<UnlistenFn> =>
    subscribeEvent<DownloadProgressEvent>('tela://download-progress', cb),
  onProjectsChanged: (
    cb: (ev: { projectId?: string | null; source?: string; ts?: number }) => void
  ): Promise<UnlistenFn> =>
    subscribeEvent<{ projectId?: string | null; source?: string; ts?: number }>(
      'tela://projects-changed',
      cb
    ),
  onHistoryChanged: (
    cb: (ev: { recordId?: string | null; source?: string; ts?: number }) => void
  ): Promise<UnlistenFn> =>
    subscribeEvent<{ recordId?: string | null; source?: string; ts?: number }>(
      'tela://history-changed',
      cb
    ),

  pickMediaFiles: async (
    kind: 'image' | 'video' | 'audio' | 'visual',
    multiple = true
  ): Promise<string[]> => {
    if (!isTauriRuntime()) {
      const accept =
        kind === 'image'
          ? '.png,.jpg,.jpeg,.webp,.bmp,image/*'
          : kind === 'video'
            ? '.mp4,.mov,.mkv,.webm,.avi,video/*'
            : kind === 'visual'
              ? '.mp4,.mov,.mkv,.webm,.avi,.png,.jpg,.jpeg,.webp,.bmp,video/*,image/*'
              : '.wav,.mp3,.flac,.aac,.m4a,.ogg,audio/*'
      return pickAndUploadBrowserFiles(accept, multiple)
    }
    const filters =
      kind === 'image'
        ? [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }]
        : kind === 'video'
          ? [{ name: '视频', extensions: ['mp4', 'mov', 'mkv', 'webm', 'avi'] }]
          : kind === 'visual'
            ? [
                {
                  name: '视频或图片',
                  extensions: ['mp4', 'mov', 'mkv', 'webm', 'avi', 'png', 'jpg', 'jpeg', 'webp', 'bmp']
                }
              ]
            : [{ name: '音频', extensions: ['wav', 'mp3', 'flac', 'aac', 'm4a', 'ogg'] }]
    const res = await tauriOpen({ multiple, filters })
    if (!res) return []
    return Array.isArray(res) ? res : [res]
  },

  pickFolder: async (title = '选择目录'): Promise<string | null> => {
    if (!isTauriRuntime()) {
      const val = window.prompt(`${title}（请输入服务器绝对路径，例如 /root/cloud/models）`, '')
      return val && val.trim() ? val.trim() : null
    }
    const res = await tauriOpen({ directory: true, multiple: false, title })
    return typeof res === 'string' ? res : null
  },

  pickPackZipToImport: async (): Promise<string | null> => {
    if (!isTauriRuntime()) {
      const paths = await pickAndUploadBrowserFiles('.zip,application/zip', false)
      return paths[0] ?? null
    }
    const res = await tauriOpen({
      multiple: false,
      title: '导入导演工程包',
      filters: [{ name: '导演工程包', extensions: ['zip'] }]
    })
    return typeof res === 'string' ? res : null
  },

  pickExportMoviePath: async (defaultName: string): Promise<string | null> => {
    if (!isTauriRuntime()) {
      return `__web_auto__:${defaultName}`
    }
    return tauriSave({
      title: '导出完整影片',
      defaultPath: `${defaultName}.mp4`,
      filters: [{ name: 'MP4 视频', extensions: ['mp4'] }]
    })
  },

  pickExportPackPath: async (defaultName: string): Promise<string | null> => {
    if (!isTauriRuntime()) {
      return `__web_auto__:${defaultName}`
    }
    return tauriSave({
      title: '导出导演工程包',
      defaultPath: `${defaultName}.mmxpack.zip`,
      filters: [{ name: '工程包', extensions: ['zip'] }]
    })
  },

  openLocalPath: async (path: string) => {
    if (!isTauriRuntime()) {
      if (
        /\.(mp4|mov|mkv|webm|avi|png|jpg|jpeg|webp|bmp|gif|wav|mp3|flac|aac|m4a|ogg|zip|json)$/i.test(
          path.trim()
        )
      ) {
        triggerBrowserDownload(path)
      } else {
        await copyTextToClipboard(path)
      }
      return
    }
    return rpcInvoke<void>('open_path_in_os', { path })
  },
  revealLocalPath: async (path: string) => {
    if (!isTauriRuntime()) {
      if (
        /\.(mp4|mov|mkv|webm|avi|png|jpg|jpeg|webp|bmp|gif|wav|mp3|flac|aac|m4a|ogg|zip|json)$/i.test(
          path.trim()
        )
      ) {
        triggerBrowserDownload(path)
      } else {
        await copyTextToClipboard(path)
      }
      return
    }
    return rpcInvoke<void>('reveal_path_in_os', { path })
  },
  revealProjectFile: async (relPath: string) => {
    if (!isTauriRuntime()) {
      triggerBrowserDownload(relPath)
      return
    }
    return rpcInvoke<void>('reveal_project_file', { relPath })
  },

  listQuickOutputs: () => rpcInvoke<QuickOutputItem[]>('list_quick_outputs'),
  deleteQuickOutput: (itemId: string) => rpcInvoke<void>('delete_quick_output', { itemId }),
  stageQuickInput: (sourcePath: string) => rpcInvoke<string>('stage_quick_input', { sourcePath }),
  runCreativeTool: (request: unknown, queuedId?: string) =>
    rpcInvoke<QuickOutputItem | { cardName: string }>('run_creative_tool', { request }, queuedId),
  quickRunVideo: (request: QuickVideoRequest, queuedId?: string) =>
    rpcInvoke<QuickOutputItem>('quick_run_video', { request }, queuedId),
  quickRunImage: (request: QuickImageRequest, queuedId?: string) =>
    rpcInvoke<QuickOutputItem>('quick_run_image', { request }, queuedId),
  quickUpscaleVideo: (
    sourcePath: string,
    upscaler: string,
    options?: QuickUpscaleOptions,
    queuedId?: string
  ) =>
    rpcInvoke<QuickOutputItem>('quick_upscale_video', {
      sourcePath,
      upscaler,
      prompt: options?.prompt ?? null,
      denoise: options?.denoise ?? null,
      options: options ?? null
    }, queuedId),
  promoteQuickToProject: (itemId: string) =>
    rpcInvoke<DirectorProject>('promote_quick_to_project', { itemId }),

  listGenerationHistory: (query?: GenerationHistoryQuery) =>
    rpcInvoke<GenerationHistoryPage>('list_generation_history', { query: query ?? null }),
  getGenerationRecord: (recordId: string) =>
    rpcInvoke<GenerationRecord>('get_generation_record', { recordId }),
  deleteGenerationRecord: (recordId: string, deleteFile = false) =>
    rpcInvoke<boolean>('delete_generation_record', { recordId, deleteFile }),
  deleteGenerationRecords: (recordIds: string[], deleteFile = false) =>
    rpcInvoke<number>('delete_generation_records', { recordIds, deleteFile }),
  clearFailedGenerationRecords: () => rpcInvoke<number>('clear_failed_generation_records'),

  // 整合包增强层（教程 / 配音与 MV / 本地提示词 AI 优化）
  getKitStatus: () => rpcInvoke<KitStatus>('get_kit_status'),
  createMvProject: (request: MvRequest) => rpcInvoke<DirectorProject>('create_mv_project', { request }),
  listStudioMedia: () => rpcInvoke<StudioMediaResult[]>('list_studio_media'),
  runStudioMedia: (request: StudioMediaRequest) =>
    rpcInvoke<StudioMediaResult>('run_studio_media', { request }),
  optimizePrompt: (request: PromptOptimizeRequest) =>
    rpcInvoke<PromptOptimizeResponse>('optimize_prompt', {
      prompt: request.prompt,
      action: request.action ?? 'expand',
      language: request.language ?? 'en',
      kind: request.kind ?? 'video',
      video: request.video,
      image: request.image
    })
}
