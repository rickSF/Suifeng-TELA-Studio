import { readLocalJson, writeLocalJson } from '@/shared/lib/studioStorage'
import { studioKey } from '@/shared/lib/compute'
import { queueFiles } from '@/shared/lib/queueFiles'
import { PullButton } from '@/features/kit/ComputeSwitch'
// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  IconAlertTriangle,
  IconArrowUpRight,
  IconCheck,
  IconColumns,
  IconCopy,
  IconDownload,
  IconExternalLink,
  IconFolderOpen,
  IconMusic,
  IconPlayerPauseFilled,
  IconSparkles,
  IconStar,
  IconX,
  IconTrash,
  IconVideo,
  IconWand
} from '@tabler/icons-react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { BeforeAfterSlider } from '@/components/studio/BeforeAfterSlider'
import { MediaZoomViewer } from '@/components/studio/MediaZoomViewer'
import { openMediaLightbox, StudioImage } from '@pixlab-studio/studio'
import {
  buildMediaUrl,
  buildThumbUrl,
  buildVideoPreviewUrl,
  copyTextToClipboard,
  isTauriRuntime,
  needsBrowserCompatVideo,
  telaApi
} from '@/shared/lib/telaBridge'
import { useStudioStore, type ExtendedQuickDraftPrefill } from '@/stores/useStudioStore'
import type {
  DirectorProject,
  DirectorQualityPreset,
  DirectorShot,
  DirectorShotTake,
  GenerationRecord,
  HistoryAssetItem,
  QuickOutputItem,
  QuickVideoRefMode
} from '@/shared/types/director'
import { cn } from '@/lib/utils'

// Studio storage scopes this index per local workspace / connected cloud instance.
// Keep only IDs and user labels here; old ledgers and the source media stay untouched.
const MARKS_KEY = 'v12:history-marks'
const MARKS_CHANGED = 'studio:history-marks-changed'
export type HistoryMark = { favorite: boolean; tags: string[] }
export function historyMarkKey(r: GenerationRecord) {
  if (r.quickItemId) return 'quick:' + r.quickItemId
  if (r.takeId && r.projectId) return 'take:' + r.projectId + ':' + r.takeId
  return 'record:' + r.id
}
const asTags = (raw: unknown) => Array.isArray(raw)
  ? [...new Set(raw.filter((t): t is string => typeof t === 'string').map(t => t.trim()).filter(Boolean))]
  : []
function loadMarks() {
  const marks = new Map<string, HistoryMark>()
  for (const item of readLocalJson<(HistoryMark & { key: string })[]>(MARKS_KEY, [])) {
    if (typeof item?.key !== 'string') continue
    const tags = asTags(item.tags)
    if (item.favorite === true || tags.length) marks.set(item.key, { favorite: item.favorite === true, tags })
  }
  return marks
}
export function updateHistoryMark(keys: string[], patch: Partial<HistoryMark>) {
  const marks = loadMarks()
  for (const key of keys) {
    const previous = marks.get(key)
    const tags = asTags(patch.tags ?? previous?.tags)
    const favorite = patch.favorite ?? previous?.favorite ?? false
    if (favorite || tags.length) marks.set(key, { favorite, tags })
    else marks.delete(key)
  }
  const payload = [...marks].map(([key, value]) => ({ key, ...value }))
  writeLocalJson(MARKS_KEY, payload)
  if (JSON.stringify(readLocalJson<unknown[]>(MARKS_KEY, [])) !== JSON.stringify(payload)) {
    useStudioStore.getState().pushToast('error', '收藏或标签保存失败，请检查本机存储空间。')
    return false
  }
  window.dispatchEvent(new Event(MARKS_CHANGED))
  return true
}
export function useHistoryMarks() {
  const [marks, setMarks] = useState(loadMarks)
  useEffect(() => {
    const refresh = () => setMarks(loadMarks())
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key === studioKey(MARKS_KEY)) refresh()
    }
    window.addEventListener(MARKS_CHANGED, refresh)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(MARKS_CHANGED, refresh)
      window.removeEventListener('storage', onStorage)
    }
  }, [])
  return marks
}

export function historyToolPath(rec: GenerationRecord): string | null {
  return rec.status === 'succeeded' ? toolMediaPath(rec.outputRelPath) : null
}

const TOOL_VIDEO = /\.(mp4|mov|mkv|webm|avi)$/i
function toolMediaPath(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const path = value.replaceAll('\\', '/')
  if (!/^(outputs|projects)\//.test(path) || /[:?#\x00-\x1f]/.test(path)) return null
  if (path.split('/').some(s => !s || s === '.' || s === '..')) return null
  return /\.(png|jpe?g|webp|bmp|mp4|mov|mkv|webm|avi)$/i.test(path) ? path : null
}

// Reuse edits on the original source, never on the rendered result. A direct
// "到…" action intentionally starts a new edit from the selected output instead.
export function toolDraftFromRecord(rec: GenerationRecord) {
  const meta = rec.extraParams ?? {}
  const kind = meta.tool
  if (kind !== 'facefix' && kind !== 'inpaint' && kind !== 'dub') return null
  const canvas = toolMediaPath(rec.sourceRelPath)
  if (!canvas || (kind === 'dub' && !TOOL_VIDEO.test(canvas))) {
    throw Error('原始素材路径无效。请在创作工具中重新选择本工作区的原始图片或视频。')
  }
  const mask = kind === 'dub' || !meta.mask ? '' : toolMediaPath(meta.mask)
  if (mask === null || (TOOL_VIDEO.test(mask) && (!TOOL_VIDEO.test(canvas) || !/\.mp4$/i.test(mask)))) {
    throw Error('历史蒙版路径或格式无效。请在创作工具中重新导入蒙版。')
  }
  const bounded = (n: unknown, min: number, max: number, fallback: number, integer = true) =>
    typeof n === 'number' && Number.isFinite(n) && (!integer || Number.isInteger(n)) && n >= min && n <= max ? n : fallback
  const seed = bounded(rec.seed, 0, Number.MAX_SAFE_INTEGER, -1)
  const draft = {
    canvas, mask, prompt: rec.prompt || '',
    grow: bounded(meta.grow, 0, 128, 0), feather: bounded(meta.feather, 0, 256, 0),
    denoise: bounded(meta.denoise, 0.05, 1, 0.65, false), invert: meta.invert === true,
    seed: seed < 0 ? '' : String(seed), steps: bounded(rec.steps, 1, 60, 12)
  }
  return { kind, draft } as const
}

type HistoryTool = 'facefix' | 'inpaint' | 'dub' | 'refmod'
async function openHistoryTool(kind: HistoryTool, onClose: () => void, source: string | Record<string, unknown>) {
  const editor = useStudioStore.getState()
  if (editor.viewMode === 'project') {
    await editor.flushSave()
    const now = useStudioStore.getState()
    if (now.dirty || now.saving || now.activeProject?.id !== editor.activeProject?.id) {
      editor.pushToast('error', '请先保存当前工程，再将素材带入创作工具。')
      return
    }
  }
  const isNewEdit = typeof source === 'string'
  const next = isNewEdit ? { kind, path: source } : {}
  const active = 'v12:active'
  const incoming = 'v12:take-in'
  const key = 'v12:tool:' + kind
  const previous = readLocalJson<Record<string, unknown>>(key, {})
  const lastTab = readLocalJson<string>(active, 'facefix')
  if (!isNewEdit) writeLocalJson(key, source)
  writeLocalJson(incoming, next)
  writeLocalJson(active, kind)
  if (JSON.stringify(readLocalJson(incoming, {})) !== JSON.stringify(next) ||
      readLocalJson<string>(active, '') !== kind ||
      (!isNewEdit && JSON.stringify(readLocalJson(key, {})) !== JSON.stringify(source))) {
    writeLocalJson(incoming, {})
    writeLocalJson(active, lastTab)
    if (!isNewEdit) writeLocalJson(key, previous)
    editor.pushToast('error', '未能带入素材，请检查本机存储空间。')
    return
  }
  onClose()
  if (editor.viewMode === 'project') await editor.goHome('tools')
  else editor.setHomeSection('tools')
}

function HistoryActions({ record, onClose }: { record: GenerationRecord; onClose: () => void }) {
  const marks = useHistoryMarks()
  const key = historyMarkKey(record)
  const mark = marks.get(key)
  const tags = mark?.tags ?? []
  const [draft, setDraft] = useState('')
  const pushToast = useStudioStore(s => s.pushToast)
  const path = historyToolPath(record)
  const addTags = () => {
    const next = asTags([...tags, ...draft.split(/[,，、]/)])
    if (next.some(tag => tag.length > 24) || next.length > 12) {
      pushToast('error', '每条作品最多添加 12 个标签，每个标签最多 24 个字符。')
      return
    }
    if (updateHistoryMark([key], { tags: next })) setDraft('')
  }
  const sendTo = async (kind: HistoryTool) => {
    if (path) await openHistoryTool(kind, onClose, path)
  }
  return (
    <section aria-label="收藏、标签与创作工具" className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant={mark?.favorite ? 'accent' : 'secondary'}
          aria-pressed={!!mark?.favorite} onClick={() => updateHistoryMark([key], { favorite: !mark?.favorite })}>
          <IconStar fill={mark?.favorite ? 'currentColor' : 'none'} />
          {mark?.favorite ? '已收藏' : '收藏'}
        </Button>
        {path && <>
          <Button size="sm" variant="outline" onClick={() => void sendTo('facefix')}>到脸部修复<IconArrowUpRight /></Button>
          <Button size="sm" variant="outline" onClick={() => void sendTo('refmod')}>到 RefMod<IconArrowUpRight /></Button>
          <Button size="sm" variant="outline" onClick={() => void sendTo('inpaint')}>到局部重绘<IconArrowUpRight /></Button>
          {TOOL_VIDEO.test(path) && (
            <Button size="sm" variant="outline" onClick={() => void sendTo('dub')}>到视频配音<IconArrowUpRight /></Button>
          )}
        </>}
      </div>
      <form className="flex items-center gap-2" onSubmit={e => { e.preventDefault(); addTags() }}>
        <Input aria-label="添加作品标签" placeholder="添加标签，多个用逗号分隔" className="min-w-0 flex-1"
          value={draft} maxLength={300} onChange={e => setDraft(e.target.value)} />
        <Button type="submit" size="sm" variant="secondary" disabled={!draft.trim()}>添加</Button>
      </form>
      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {tags.map(label => (
            <button type="button" key={label} title={'移除标签 ' + label} aria-label={'移除标签 ' + label}
              className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-md bg-[var(--studio-surface-2)] px-2 py-1 text-xs hover:text-rose-500"
              onClick={() => updateHistoryMark([key], { tags: tags.filter(t => t !== label) })}>
              <span className="truncate">{label}</span><IconX className="size-3 shrink-0" />
            </button>
          ))}
        </div>
      )}
      <p className="text-xs text-muted-foreground">收藏与标签仅保存在此设备，按算力工作区分开显示。</p>
    </section>
  )
}

export function formatDateTime(ts: number): string {
  if (!ts || ts <= 0) return '—'
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—'
  const sec = ms / 1000
  if (sec < 60) return `${sec.toFixed(1)} 秒`
  const m = Math.floor(sec / 60)
  const s = (sec % 60).toFixed(1)
  return `${m} 分 ${s} 秒`
}

export function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

const PRESET_LABELS: Record<string, string> = {
  turbo_draft: '极速样片',
  spectral_fast: '细节增强',
  standard: '标准成片',
  master_vsr: '2x 超清母带',
  custom: '自定义模式',
  generate: '文生图',
  edit: '图片编辑',
  native: '原画质导出',
  canvas: '工程画幅导出',
  '1080p': '1080p 导出',
  '2x': '2x 高清导出'
}

const AUDIO_LABELS: Record<string, string> = {
  generate: 'AI 立体声',
  none: '静音',
  mute: '静音',
  forced: '保留原声',
  source: '保留原声',
  mix: '多轨混音'
}

const REF_MODE_LABELS: Record<string, string> = {
  none: '纯文生',
  keyframes: '首尾帧',
  omni: '全能参考',
  edit: '原图精修',
  refine: '二次采样细化',
  t2v: '文生视频',
  i2v: '图生视频',
  fl2v: '首尾帧过渡',
  r2v: '全能参考',
  v2v: '视频重绘',
  rv2v: '参考视频重绘'
}

export function formatPreset(preset?: string | null): string {
  if (!preset) return '—'
  if (preset.startsWith('upscale:')) {
    return `超清放大 (${preset.slice(8)})`
  }
  if (preset.startsWith('refine:')) {
    return `二次采样细化 (${preset.slice(7)})`
  }
  return PRESET_LABELS[preset] || preset
}

export function statusMeta(status: GenerationRecord['status']): {
  label: string
  variant: 'success' | 'destructive' | 'secondary'
} {
  if (status === 'succeeded') return { label: '成功', variant: 'success' }
  if (status === 'failed') return { label: '失败', variant: 'destructive' }
  return { label: '已取消', variant: 'secondary' }
}

/** 将快捷创作单项转换为兜底 GenerationRecord（当历史账本尚未找到匹配 quickItemId 时仍可完整弹窗展示） */
export function quickItemToFallbackRecord(item: QuickOutputItem): GenerationRecord {
  const isImg = item.kind === 'image' || /\.(png|jpe?g|webp|bmp)$/i.test(item.relPath)
  const taskKind =
    item.kind === 'upscale'
      ? 'upscale'
      : item.preset?.startsWith('refine:')
        ? 'refine'
        : isImg
          ? item.preset === 'edit'
            ? 'i2i'
            : 't2i'
          : 't2v'
  const taskLabel =
    taskKind === 'upscale'
      ? '超清放大'
      : taskKind === 'refine'
        ? '二次采样细化'
        : taskKind === 'i2i'
          ? '图片编辑'
          : taskKind === 't2i'
            ? '文生图'
            : '视频创作'

  const wallMs = Math.round(item.wallMs || 0)
  return {
    id: `quick_fallback_${item.id}`,
    source: 'quick_lab',
    sourceLabel: '快速创作',
    mediaKind: isImg ? 'image' : 'video',
    taskKind,
    taskLabel,
    status: 'succeeded',
    submittedAt: item.createdAt - wallMs,
    finishedAt: item.createdAt,
    durationMs: wallMs,
    quickItemId: item.id,
    prompt: item.prompt,
    model: item.model ?? null,
    preset: item.preset ?? null,
    width: item.width ?? null,
    height: item.height ?? null,
    mediaDurationSec: item.durationSec ?? null,
    seed: item.seed ?? null,
    refImageRels: [],
    refVideoRels: [],
    refAudioRels: [],
    sourceRelPath: item.sourceRelPath ?? null,
    outputRelPath: item.relPath,
    thumbRelPath: item.thumbRelPath ?? null
  }
}

/** 将导演台单镜 Take 转换为兜底 GenerationRecord（先秒开详情弹窗，再异步匹配历史账本补全完整参数） */
export function directorTakeToFallbackRecord(
  project: DirectorProject,
  shot: DirectorShot,
  take: DirectorShotTake
): GenerationRecord {
  const isUpscale = Boolean(take.preset?.startsWith('upscale:'))
  const taskKind = isUpscale ? 'upscale' : shot.dubMode ? 'dub' : shot.mode
  const taskLabel = isUpscale
    ? '超清放大'
    : shot.dubMode
      ? '无损 AI 配音'
      : REF_MODE_LABELS[shot.mode] || '分镜生成'
  const wallMs = Math.round(take.wallMs || 0)
  const combinedPrompt =
    project.shared.commonEnabled && project.shared.commonPrompt.trim()
      ? [project.shared.commonPrompt.trim(), shot.prompt.trim()].filter(Boolean).join('\n')
      : shot.prompt.trim()
  return {
    id: `take_fallback_${take.id}`,
    source: isUpscale ? 'director_upscale' : 'director_shot',
    sourceLabel: isUpscale ? '导演台超清' : '导演台分镜',
    mediaKind: 'video',
    taskKind,
    taskLabel,
    status: 'succeeded',
    submittedAt: take.createdAt - wallMs,
    finishedAt: take.createdAt,
    durationMs: wallMs,
    projectId: project.id,
    projectTitle: project.title,
    shotId: shot.id,
    shotTitle: shot.title,
    takeId: take.id,
    prompt: combinedPrompt,
    negativePrompt: project.pipeline.negativePrompt || null,
    model: take.model ?? null,
    preset: take.preset ?? project.pipeline.preset ?? null,
    aspectRatio: project.canvas.aspectRatio,
    width: take.width ?? null,
    height: take.height ?? null,
    mediaDurationSec: take.durationSec ?? shot.durationSec,
    fps: project.canvas.fps,
    steps: project.pipeline.steps,
    cfg: project.pipeline.useTurboLora ? 1.0 : project.pipeline.cfg,
    sampler: project.pipeline.sampler,
    seed: take.seed ?? shot.seed ?? null,
    audioMode: shot.audioOverride ? shot.audioMode : project.canvas.audioMode,
    refMode: shot.mode,
    extraParams: shot.refmodId && !isUpscale
      ? { refmodId: shot.refmodId, refmodStrength: shot.refmodStrength }
      : null,
    firstFrameRel: shot.startFrame?.relPath ?? null,
    lastFrameRel: shot.endFrame?.relPath ?? null,
    refImageRels: shot.refs.map((r) => r.relPath),
    refVideoRels: shot.refVideos.map((r) => r.relPath),
    refAudioRels: shot.refAudios.map((r) => r.relPath),
    outputRelPath: take.relPath,
    thumbRelPath: take.thumbRelPath ?? null
  }
}

/** 将左侧「历史生成」资产条目转换为兜底 GenerationRecord（当账本中暂无匹配记录时仍可查看基本信息与预览） */
export function historyAssetToFallbackRecord(item: HistoryAssetItem): GenerationRecord {
  const mediaKind = item.mediaType === 'image' ? 'image' : 'video'
  return {
    id: `hist_fallback_${item.id}`,
    source: 'history_asset',
    sourceLabel: item.sourceLabel || '历史素材',
    mediaKind,
    taskKind: mediaKind === 'image' ? 't2i' : 't2v',
    taskLabel: item.sourceLabel || (mediaKind === 'image' ? '历史图片' : '历史视频'),
    status: 'succeeded',
    submittedAt: item.createdAt,
    finishedAt: item.createdAt,
    durationMs: 0,
    prompt: item.filename || '',
    model: item.subtitle ?? null,
    refImageRels: [],
    refVideoRels: [],
    refAudioRels: [],
    outputRelPath: item.relPath,
    thumbRelPath: item.thumbRelPath ?? null
  }
}

/** 将一条历史记录转换为快捷创作台可一键回填的 QuickDraftPrefill */
export function buildQuickPrefillFromRecord(
  rec: GenerationRecord
): Omit<ExtendedQuickDraftPrefill, 'nonce'> {
  const extra = rec.extraParams || {}
  if (rec.taskKind === 'upscale') {
    const upRaw =
      rec.upscaler ||
      (typeof extra.upscaler === 'string' ? extra.upscaler : undefined) ||
      (rec.preset?.startsWith('upscale:') ? rec.preset.slice(8) : undefined)
    const baseUp = upRaw ? upRaw.split(':')[0] : undefined
    const validUp =
      baseUp === 'relayvsr' ||
      baseUp === 'relayvsr-x4' ||
      baseUp === 'seedvr2' ||
      baseUp === 'seedvr2-7b' ||
      baseUp === 'taomate_refvsr'
        ? baseUp
        : undefined
    const rawColorFix = extra.colorFix ?? extra.upscaleColorFix
    const upscaleColorFix =
      rawColorFix === 'lab' ||
      rawColorFix === 'wavelet' ||
      rawColorFix === 'adain' ||
      rawColorFix === 'off'
        ? rawColorFix
        : null
    const rawSteps = extra.steps ?? extra.upscaleSteps
    const upscaleSteps = rawSteps === 1 ? 1 : rawSteps === 2 ? 2 : null
    const rawScale = extra.scale ?? extra.upscaleScale
    const rawDenoise = extra.upscaleDenoise ?? extra.denoise
    return {
      tab: 'upscale',
      upscaleSourcePath: rec.sourceRelPath || rec.outputRelPath || null,
      upscaler: validUp,
      upscalePrompt:
        typeof extra.upscalePrompt === 'string'
          ? extra.upscalePrompt
          : typeof extra.prompt === 'string'
            ? extra.prompt
            : null,
      upscaleDenoise: typeof rawDenoise === 'number' ? rawDenoise : null,
      upscaleScale: typeof rawScale === 'number' ? rawScale : null,
      upscaleColorFix,
      upscaleNoise: typeof extra.noise === 'number' ? extra.noise : null,
      upscaleTile: typeof extra.tile === 'number' ? extra.tile : null,
      upscaleTileOverlap: typeof extra.tileOverlap === 'number' ? extra.tileOverlap : null,
      upscaleBatch: typeof extra.batch === 'number' ? extra.batch : null,
      upscaleOverlap: typeof extra.overlap === 'number' ? extra.overlap : null,
      upscaleDetail: typeof extra.detail === 'number' ? extra.detail : null,
      upscaleInterval: typeof extra.interval === 'number' ? extra.interval : null,
      upscaleSteps,
      seed: rec.seed ?? null
    }
  }
  if (rec.mediaKind === 'image') {
    const mpRaw = typeof extra.megapixels === 'number' ? extra.megapixels : 1.0
    const rawModel =
      (typeof extra.imageModel === 'string' ? extra.imageModel : '') || rec.model || ''
    const lowModel = rawModel.toLowerCase()
    const imageModel: 'auto' | 'h3_image' | 'ideogram' = lowModel.includes('ideogram')
      ? 'ideogram'
      : lowModel.includes('h3_image') || lowModel.includes('h3-image')
        ? 'h3_image'
        : 'auto'
    const isEditOrRefine =
      rec.taskKind === 'i2i' ||
      rec.taskKind === 'refine' ||
      Boolean(rec.preset?.startsWith('refine:'))
    return {
      tab: 'image',
      imageMode: isEditOrRefine && rec.sourceRelPath ? 'edit' : 'generate',
      imageModel,
      prompt: rec.prompt,
      aspectRatio: rec.aspectRatio || '16:9',
      megapixels: mpRaw,
      sourceImagePath: isEditOrRefine ? rec.sourceRelPath || null : null,
      refImagePaths: rec.refImageRels || [],
      snapback: typeof extra.snapback === 'boolean' ? extra.snapback : null,
      secondPass: Boolean(extra.secondPass || rec.taskKind === 'refine'),
      secondPassScale: typeof extra.secondPassScale === 'number' ? extra.secondPassScale : undefined,
      secondPassDenoise:
        typeof extra.secondPassDenoise === 'number' ? extra.secondPassDenoise : undefined,
      secondPassSteps: typeof extra.secondPassSteps === 'number' ? extra.secondPassSteps : null,
      seed: rec.seed ?? null
    }
  }

  const refmodId = typeof extra.refmodId === 'string' ? extra.refmodId.trim() || null : null
  const refmodStrength = refmodId && typeof extra.refmodStrength === 'number' && Number.isFinite(extra.refmodStrength)
    ? Math.min(1, Math.max(0, extra.refmodStrength)) : null
  let refMode: QuickVideoRefMode = 'none'
  const hasOmniRefs =
    (rec.refImageRels && rec.refImageRels.length > 0) ||
    (rec.refVideoRels && rec.refVideoRels.length > 0) ||
    (rec.refAudioRels && rec.refAudioRels.length > 0)
  if (hasOmniRefs || (refmodId && rec.refMode === 'omni')) {
    refMode = 'omni'
  } else if (rec.firstFrameRel || rec.lastFrameRel) {
    refMode = 'keyframes'
  }
  const validPreset: DirectorQualityPreset =
    rec.preset === 'turbo_draft' ||
    rec.preset === 'spectral_fast' ||
    rec.preset === 'standard' ||
    rec.preset === 'master_vsr'
      ? rec.preset
      : 'turbo_draft'
  const rawEngine = typeof extra.turboEngine === 'string' ? extra.turboEngine : 'auto'
  const turboEngine =
    rawEngine === 'anyflow2' ||
    rawEngine === 'pih3_4step' ||
    rawEngine === 'pih3_2step' ||
    rawEngine === 'fasth3'
      ? rawEngine
      : 'auto'

  return {
    tab: 'video',
    prompt: rec.prompt,
    aspectRatio: rec.aspectRatio || '16:9',
    durationSec: rec.mediaDurationSec || 5,
    preset: validPreset,
    turboEngine,
    latentUpscale: Boolean(extra.latentUpscale),
    codecOpsd: Boolean(extra.codecOpsd),
    seed: rec.seed ?? null,
    audioMode: rec.audioMode === 'none' || rec.audioMode === 'mute' ? 'mute' : 'generate',
    refMode,
    refmodId,
    refmodStrength,
    firstFramePath: refMode === 'keyframes' ? rec.firstFrameRel || null : null,
    lastFramePath: refMode === 'keyframes' ? rec.lastFrameRel || null : null,
    refImagePaths: refMode === 'omni' ? rec.refImageRels || [] : [],
    refVideoPaths: refMode === 'omni' ? rec.refVideoRels || [] : [],
    refAudioPaths: refMode === 'omni' ? rec.refAudioRels || [] : []
  }
}

interface GenerationDetailModalProps {
  record: GenerationRecord | null
  open: boolean
  onClose: () => void
  onDeleted?: (rec: GenerationRecord) => void
  onDeleteCustom?: (rec: GenerationRecord) => Promise<boolean | void>
  onPromoteToProject?: (quickItemId: string) => void
}

export const GenerationDetailModal: React.FC<GenerationDetailModalProps> = ({
  record,
  open,
  onClose,
  onDeleted,
  onDeleteCustom,
  onPromoteToProject
}) => {
  const openProject = useStudioStore((s) => s.openProject)
  const applyQuickPrefill = useStudioStore((s) => s.applyQuickPrefill)
  const pushToast = useStudioStore((s) => s.pushToast)

  const [compareOn, setCompareOn] = useState(false)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [busyDelete, setBusyDelete] = useState(false)
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const [actionBarEl, setActionBarEl] = useState<HTMLDivElement | null>(null)
  const [playingAudioRel, setPlayingAudioRel] = useState<string | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)

  useEffect(() => {
    setCompareOn(false)
    setDeleteConfirmOpen(false)
    audioRef.current?.pause()
    setPlayingAudioRel(null)
  }, [record?.id, open])

  useEffect(() => {
    return () => {
      audioRef.current?.pause()
      audioRef.current = null
    }
  }, [])

  const toggleRefAudio = (relPath: string, url: string) => {
    if (!url) return
    if (playingAudioRel === relPath) {
      audioRef.current?.pause()
      setPlayingAudioRel(null)
      return
    }
    if (!audioRef.current) {
      audioRef.current = new Audio()
      audioRef.current.onended = () => setPlayingAudioRel(null)
      audioRef.current.onerror = () => setPlayingAudioRel(null)
    }
    audioRef.current.pause()
    audioRef.current.src = url
    void audioRef.current.play().catch(() => setPlayingAudioRel(null))
    setPlayingAudioRel(relPath)
  }

  useEffect(() => {
    if (!actionBarEl) return
    const onWheel = (e: WheelEvent) => {
      if (actionBarEl.scrollWidth <= actionBarEl.clientWidth) return
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
      if (delta === 0) return
      e.preventDefault()
      actionBarEl.scrollLeft += delta
    }
    actionBarEl.addEventListener('wheel', onWheel, { passive: false })
    return () => actionBarEl.removeEventListener('wheel', onWheel)
  }, [actionBarEl])

  const handleCopy = (key: string, text: string) => {
    if (!text) return
    void copyTextToClipboard(text).then((ok) => {
      if (!ok) {
        pushToast('error', '复制失败，请手动选中复制')
        return
      }
      setCopiedKey(key)
      pushToast('success', '已复制到剪贴板')
      setTimeout(() => {
        setCopiedKey((cur) => (cur === key ? null : cur))
      }, 1400)
    })
  }

  const handleRevealOutput = async (rec: GenerationRecord) => {
    try {
      if (rec.outputRelPath) {
        await telaApi.revealProjectFile(rec.outputRelPath)
      } else if (rec.outputAbsPath) {
        await telaApi.revealLocalPath(rec.outputAbsPath)
      } else {
        pushToast('info', '该记录没有关联的输出文件')
      }
    } catch (err) {
      pushToast('error', String(err))
    }
  }

  const handleDelete = async (rec: GenerationRecord) => {
    if (queueFiles.uses(rec.outputRelPath)) {
      pushToast('error', '队列中的任务正在使用此作品，请等任务完成或取消排队后再删除。')
      return
    }
    setBusyDelete(true)
    try {
      if (onDeleteCustom) {
        if (await onDeleteCustom(rec) === false) return
      } else {
        const canDelFile = Boolean(rec.outputRelPath?.startsWith('outputs/'))
        await telaApi.deleteGenerationRecord(rec.id, canDelFile)
        pushToast('info', canDelFile ? '已删除历史记录与本地文件' : '已移除该条历史记录')
      }
      updateHistoryMark([historyMarkKey(rec)], { favorite: false, tags: [] })
      onDeleted?.(rec)
      setDeleteConfirmOpen(false)
      onClose()
    } catch (err) {
      pushToast('error', String(err))
    } finally {
      setBusyDelete(false)
    }
  }

  const handleReuse = async (rec: GenerationRecord) => {
    try {
      const tool = toolDraftFromRecord(rec)
      if (tool) {
        await openHistoryTool(tool.kind, onClose, tool.draft)
        return
      }
      if (await applyQuickPrefill(buildQuickPrefillFromRecord(rec))) onClose()
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : String(err))
    }
  }

  const detailParams = useMemo(() => {
    if (!record) return []
    const rows: Array<{ label: string; value: string; mono?: boolean; copy?: boolean }> = []
    if (record.model) rows.push({ label: '使用模型', value: record.model, mono: true })
    rows.push({ label: '任务类型', value: record.taskLabel })
    if (record.preset) rows.push({ label: '画质/预设', value: formatPreset(record.preset) })
    if (record.refMode) {
      rows.push({
        label: '参考模式',
        value: REF_MODE_LABELS[record.refMode] || record.refMode
      })
    }
    if (record.width && record.height) {
      rows.push({
        label: '输出分辨率',
        value: `${record.width} × ${record.height}${record.aspectRatio ? ` (${record.aspectRatio})` : ''}`,
        mono: true
      })
    } else if (record.aspectRatio) {
      rows.push({ label: '画幅比例', value: record.aspectRatio, mono: true })
    }
    if (record.mediaDurationSec) {
      rows.push({
        label: '成片时长',
        value: `${record.mediaDurationSec.toFixed(1)} 秒${record.frames ? ` · ${record.frames} 帧` : ''}${record.fps ? ` · ${record.fps} fps` : ''}`,
        mono: true
      })
    } else if (record.frames && record.frames > 1) {
      rows.push({ label: '总帧数', value: `${record.frames} 帧`, mono: true })
    }
    if (record.sampler || record.steps || (record.cfg !== null && record.cfg !== undefined)) {
      const parts: string[] = []
      if (record.sampler) parts.push(record.sampler)
      if (record.steps) parts.push(`${record.steps} 步`)
      if (record.cfg !== null && record.cfg !== undefined) {
        parts.push(`CFG ${Number(record.cfg).toFixed(1)}`)
      }
      rows.push({ label: '采样参数', value: parts.join(' · '), mono: true })
    }
    if (record.seed !== null && record.seed !== undefined) {
      rows.push({ label: '随机种子', value: String(record.seed), mono: true, copy: true })
    }
    if (record.audioMode) {
      rows.push({
        label: '声音模式',
        value: AUDIO_LABELS[record.audioMode] || record.audioMode
      })
    }
    if (record.upscaler) {
      rows.push({ label: '超清引擎', value: record.upscaler, mono: true })
    }
    if (record.extraParams && typeof record.extraParams === 'object') {
      if (typeof record.extraParams.refmodId === 'string' && record.extraParams.refmodId) {
        rows.push({ label: '角色卡 RefMod', value: record.extraParams.refmodId, copy: true })
        if (typeof record.extraParams.refmodStrength === 'number') {
          rows.push({ label: '角色卡强度', value: record.extraParams.refmodStrength.toFixed(2) })
        }
      }
      if (record.extraParams.secondPass) {
        const sc =
          typeof record.extraParams.secondPassScale === 'number'
            ? `${record.extraParams.secondPassScale}x`
            : ''
        const dn =
          typeof record.extraParams.secondPassDenoise === 'number'
            ? `denoise ${record.extraParams.secondPassDenoise.toFixed(2)}`
            : ''
        const method =
          record.extraParams.secondPassMethod === 'latent_upscaler' ? '潜空间放大' : '两轮精修'
        rows.push({
          label: '二次采样',
          value: [method, sc, dn].filter(Boolean).join(' · '),
          mono: true
        })
      }
      const vb = record.extraParams.vramBudget
      const qp = record.extraParams.quantProfile
      if (typeof vb === 'string' && vb) {
        rows.push({
          label: '显存与量化',
          value: `${vb === 'auto' ? '自动预算' : vb}${typeof qp === 'string' && qp ? ` · ${qp.toUpperCase()}` : ''}`,
          mono: true
        })
      }
    }
    if (record.fileSizeBytes) {
      rows.push({ label: '文件大小', value: formatBytes(record.fileSizeBytes), mono: true })
    }
    if (record.outputRelPath || record.outputAbsPath) {
      rows.push({
        label: '文件位置',
        value: record.outputRelPath || record.outputAbsPath || '',
        mono: true,
        copy: true
      })
    }
    return rows
  }, [record])

  const detailRefMedia = useMemo(() => {
    if (!record) return []
    const refs: Array<{ label: string; relPath: string; kind: 'image' | 'video' | 'audio' }> = []
    if (record.firstFrameRel) {
      refs.push({ label: '首帧图', relPath: record.firstFrameRel, kind: 'image' })
    }
    if (record.lastFrameRel) {
      refs.push({ label: '尾帧图', relPath: record.lastFrameRel, kind: 'image' })
    }
    ;(record.refImageRels || []).forEach((rel, i) => {
      refs.push({ label: `参考图 ${i + 1}`, relPath: rel, kind: 'image' })
    })
    ;(record.refVideoRels || []).forEach((rel, i) => {
      refs.push({ label: `参考视频 ${i + 1}`, relPath: rel, kind: 'video' })
    })
    ;(record.refAudioRels || []).forEach((rel, i) => {
      refs.push({ label: `参考音频 ${i + 1}`, relPath: rel, kind: 'audio' })
    })
    if (record.sourceRelPath && record.mediaKind === 'image') {
      refs.push({
        label:
          record.taskKind === 'refine' || record.preset?.startsWith('refine:')
            ? '一轮原图'
            : record.taskKind === 'upscale'
              ? '超清原图'
              : '修图原图',
        relPath: record.sourceRelPath,
        kind: 'image'
      })
    }
    return refs
  }, [record])

  return (
    <>
    <Dialog open={open && Boolean(record)} onOpenChange={(next) => !next && !busyDelete && onClose()}>
      <DialogContent className="flex max-h-[88vh] w-[96vw] max-w-5xl flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="shrink-0 border-b border-[var(--studio-border)] px-5 py-3.5 pr-12">
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle className="text-base font-bold">
              {record ? `${record.taskLabel} · 生成详情` : '生成详情'}
            </DialogTitle>
            {record && (
              <>
                <Badge variant={statusMeta(record.status).variant}>
                  {statusMeta(record.status).label}
                </Badge>
                <Badge variant="secondary">{record.sourceLabel}</Badge>
                {record.projectTitle && (
                  <Badge variant="outline">
                    {record.projectTitle}
                    {record.shotTitle ? ` / ${record.shotTitle}` : ''}
                  </Badge>
                )}
              </>
            )}
          </div>
        </DialogHeader>

        {record && (
          <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[minmax(0,1.15fr)_minmax(340px,0.85fr)]">
            {/* 左侧：媒体预览与快捷操作 */}
            <div className="flex min-h-0 min-w-0 flex-col border-b border-[var(--studio-border)] bg-[var(--studio-bg)] lg:border-b-0 lg:border-r">
              <div className="relative flex min-h-[260px] flex-1 items-center justify-center overflow-hidden bg-[var(--studio-stage)] p-2">
                {record.status === 'succeeded' && record.outputRelPath ? (
                  compareOn && record.sourceRelPath ? (
                    <div className="size-full">
                      <BeforeAfterSlider
                        key={`${record.id}:${record.outputRelPath}`}
                        kind={record.mediaKind}
                        leftUrl={
                          record.mediaKind === 'video'
                            ? buildVideoPreviewUrl(record.sourceRelPath)
                            : buildMediaUrl(record.sourceRelPath)
                        }
                        rightUrl={
                          record.mediaKind === 'video'
                            ? buildVideoPreviewUrl(record.outputRelPath, record.width, record.height)
                            : buildMediaUrl(record.outputRelPath)
                        }
                        leftLabel="原素材"
                        rightLabel="生成结果"
                      />
                    </div>
                  ) : record.mediaKind === 'video' ? (
                    <MediaZoomViewer
                      key={record.outputRelPath}
                      kind="video"
                      src={buildVideoPreviewUrl(record.outputRelPath, record.width, record.height)}
                      alt={record.prompt}
                      compatHint={
                        needsBrowserCompatVideo(record.width, record.height)
                          ? `兼容预览 · 下载为原画 ${record.width}×${record.height}`
                          : null
                      }
                    />
                  ) : (
                    <MediaZoomViewer
                      kind="image"
                      src={buildMediaUrl(record.outputRelPath)}
                      alt={record.prompt}
                      onOpenLightbox={() =>
                        openMediaLightbox({
                          url: buildMediaUrl(record.outputRelPath!),
                          kind: 'image',
                          title: record.prompt || record.taskLabel
                        })
                      }
                    />
                  )
                ) : (
                  <div className="flex flex-col items-center gap-2.5 p-6 text-center text-muted-foreground">
                    <IconAlertTriangle className="size-9 text-rose-500 dark:text-rose-400" />
                    <div className="text-sm font-medium text-foreground">
                      {record.status === 'failed'
                        ? '本次任务生成失败'
                        : record.status === 'cancelled'
                          ? '本次任务已手动停止'
                          : '输出文件不可用'}
                    </div>
                    {record.error && (
                      <div className="allow-select max-w-md text-xs leading-relaxed text-rose-600 dark:text-rose-300">
                        {record.error}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* 底部快捷操作栏 */}
              <div
                ref={setActionBarEl}
                className="flex min-w-0 shrink-0 items-center overflow-x-auto overflow-y-hidden border-t border-[var(--studio-border)] bg-[var(--studio-surface)] px-4 py-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              >
                <div className="flex min-w-max flex-1 flex-nowrap items-center justify-between gap-2">
                  <div className="flex shrink-0 flex-nowrap items-center gap-2">
                    {record.sourceRelPath && record.outputRelPath && (
                      <Button
                        size="sm"
                        variant={compareOn ? 'accent' : 'secondary'}
                        className="shrink-0 whitespace-nowrap"
                        onClick={() => setCompareOn((v) => !v)}
                      >
                        <IconColumns />
                        {compareOn ? '退出对比' : 'A/B 对比'}
                      </Button>
                    )}
                    {(record.outputRelPath || record.outputAbsPath) && (
                      <Button
                        size="sm"
                        variant="secondary"
                        className="shrink-0 whitespace-nowrap"
                        onClick={() => void handleRevealOutput(record)}
                      >
                        {isTauriRuntime() ? <IconFolderOpen /> : <IconDownload />}
                        {isTauriRuntime() ? '打开所在文件夹' : '下载文件'}
                      </Button>
                    )}
                    {record.status === 'succeeded' && record.outputRelPath && <PullButton id={record.id} />}
                    {record.projectId && (
                      <Button
                        size="sm"
                        variant="secondary"
                        className="shrink-0 whitespace-nowrap"
                        onClick={() => {
                          const pid = record.projectId!
                          onClose()
                          void openProject(pid)
                        }}
                      >
                        <IconExternalLink />
                        打开所属项目
                      </Button>
                    )}
                    {onPromoteToProject && record.quickItemId && (
                      <Button
                        size="sm"
                        variant="secondary"
                        className="shrink-0 whitespace-nowrap"
                        onClick={() => {
                          const qid = record.quickItemId!
                          onClose()
                          onPromoteToProject(qid)
                        }}
                      >
                        <IconArrowUpRight />
                        转入导演台
                      </Button>
                    )}
                    {record.taskKind !== 'export' && record.taskKind !== 'mv' && (
                      <Button
                        size="sm"
                        variant="accent"
                        className="shrink-0 whitespace-nowrap"
                        onClick={() => void handleReuse(record)}
                      >
                        {record.mediaKind === 'image' ? (
                          <IconWand />
                        ) : record.taskKind === 'upscale' ? (
                          <IconSparkles />
                        ) : (
                          <IconArrowUpRight />
                        )}
                        {['facefix', 'inpaint', 'dub'].includes(String(record.extraParams?.tool))
                          ? '复用原素材与参数' : '复用参数再生成'}
                      </Button>
                    )}
                  </div>

                  <Button
                    size="sm"
                    variant="destructive"
                    className="shrink-0 whitespace-nowrap"
                    disabled={busyDelete}
                    onClick={() => setDeleteConfirmOpen(true)}
                  >
                    <IconTrash />
                    删除
                  </Button>
                </div>
              </div>
            </div>

            {/* 右侧：结构化元数据详情 */}
            <div className="flex min-h-0 flex-col gap-4 overflow-y-auto bg-[var(--studio-surface)] p-5">
              <HistoryActions key={historyMarkKey(record)} record={record} onClose={onClose} />
              <Card>
                <CardContent className="grid grid-cols-2 gap-3 p-3.5">
                  <div className="flex flex-col gap-0.5">
                    <span className="text-xs text-muted-foreground">提交时间</span>
                    <span className="allow-select font-mono text-[13px] font-semibold tabular-nums text-foreground">
                      {formatDateTime(record.submittedAt)}
                    </span>
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <span className="text-xs text-muted-foreground">生成耗时</span>
                    <span className="font-mono text-[13px] font-semibold tabular-nums text-[var(--studio-accent)]">
                      {formatDurationMs(record.durationMs)}
                    </span>
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <span className="text-xs text-muted-foreground">完成时间</span>
                    <span className="allow-select font-mono text-xs tabular-nums text-muted-foreground">
                      {formatDateTime(record.finishedAt)}
                    </span>
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <span className="text-xs text-muted-foreground">来源入口</span>
                    <span className="truncate text-xs font-medium text-foreground">
                      {record.sourceLabel}
                      {record.projectTitle ? ` · ${record.projectTitle}` : ''}
                    </span>
                  </div>
                </CardContent>
              </Card>

              {record.error && (
                <div className="allow-select rounded-xl border border-rose-500/35 bg-rose-500/8 p-3.5 text-xs leading-relaxed text-rose-600 dark:text-rose-300">
                  <div className="mb-1 font-semibold">错误信息</div>
                  {record.error}
                </div>
              )}

              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-foreground">提示词</span>
                  {record.prompt && (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => handleCopy('prompt', record.prompt)}
                    >
                      {copiedKey === 'prompt' ? (
                        <IconCheck className="text-emerald-500" />
                      ) : (
                        <IconCopy />
                      )}
                      复制提示词
                    </Button>
                  )}
                </div>
                <div className="allow-select max-h-40 overflow-y-auto whitespace-pre-wrap rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/60 p-3 text-[13px] leading-relaxed text-foreground">
                  {record.prompt || '（无）'}
                </div>
              </div>

              {record.negativePrompt && (
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-muted-foreground">负向提示词</span>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => handleCopy('neg', record.negativePrompt || '')}
                    >
                      {copiedKey === 'neg' ? (
                        <IconCheck className="text-emerald-500" />
                      ) : (
                        <IconCopy />
                      )}
                      复制
                    </Button>
                  </div>
                  <div className="allow-select max-h-24 overflow-y-auto whitespace-pre-wrap rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40 p-2.5 text-xs leading-relaxed text-muted-foreground">
                    {record.negativePrompt}
                  </div>
                </div>
              )}

              {detailRefMedia.length > 0 && (
                <div className="flex flex-col gap-2">
                  <span className="text-xs font-semibold text-foreground">
                    参考素材 ({detailRefMedia.length})
                  </span>
                  {detailRefMedia.some((m) => m.kind === 'image') && (
                    <div className="grid grid-cols-3 gap-2">
                      {detailRefMedia
                        .filter((m) => m.kind === 'image')
                        .map((m, idx) => {
                          const fullUrl = buildMediaUrl(m.relPath)
                          const thumbUrl = buildThumbUrl(m.relPath, null, 320)
                          return (
                            <button
                              key={`${m.relPath}-${idx}`}
                              type="button"
                              onClick={() =>
                                openMediaLightbox({
                                  url: fullUrl,
                                  kind: 'image',
                                  title: m.label
                                })
                              }
                              className="group relative aspect-square cursor-zoom-in overflow-hidden rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]"
                            >
                              <StudioImage
                                src={thumbUrl}
                                fallbackSrc={fullUrl}
                                compact
                                alt={m.label}
                                loading="lazy"
                                draggable={false}
                                className="size-full object-cover transition-transform group-hover:scale-105"
                              />
                              <span className="absolute bottom-1 left-1 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white">
                                {m.label}
                              </span>
                            </button>
                          )
                        })}
                    </div>
                  )}
                  {detailRefMedia.some((m) => m.kind !== 'image') && (
                    <div className="flex flex-wrap gap-1.5">
                      {detailRefMedia
                        .filter((m) => m.kind !== 'image')
                        .map((m, idx) => {
                          const url = buildMediaUrl(m.relPath)
                          if (m.kind === 'video') {
                            return (
                              <button
                                key={`${m.relPath}-${idx}`}
                                type="button"
                                onClick={() =>
                                  openMediaLightbox({
                                    url,
                                    kind: 'video',
                                    title: m.label
                                  })
                                }
                                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-xs font-medium text-sky-700 hover:bg-sky-500/15 dark:text-sky-300"
                              >
                                <IconVideo className="size-3.5" />
                                <span>{m.label}</span>
                              </button>
                            )
                          }
                          const isPlayingAud = playingAudioRel === m.relPath
                          return (
                            <button
                              key={`${m.relPath}-${idx}`}
                              type="button"
                              title={isPlayingAud ? '点击暂停试听' : '点击试听参考音频'}
                              onClick={() => toggleRefAudio(m.relPath, url)}
                              className={cn(
                                'inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition',
                                isPlayingAud
                                  ? 'border-amber-500 bg-amber-500/20 text-amber-800 dark:text-amber-200'
                                  : 'border-amber-500/30 bg-amber-500/10 text-amber-700 hover:bg-amber-500/18 dark:text-amber-300'
                              )}
                            >
                              {isPlayingAud ? (
                                <IconPlayerPauseFilled className="size-3.5" />
                              ) : (
                                <IconMusic className="size-3.5" />
                              )}
                              <span>{m.label}</span>
                            </button>
                          )
                        })}
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-col gap-2">
                <span className="text-xs font-semibold text-foreground">生成参数明细</span>
                <div className="flex flex-col divide-y divide-[var(--studio-border)] rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40">
                  {detailParams.map((row) => (
                    <div
                      key={row.label}
                      className="flex items-start justify-between gap-3 px-3.5 py-2.5 text-xs"
                    >
                      <span className="shrink-0 text-muted-foreground">{row.label}</span>
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={cn(
                            'allow-select break-all text-right text-foreground',
                            row.mono && 'font-mono text-[11.5px]'
                          )}
                        >
                          {row.value}
                        </span>
                        {row.copy && (
                          <button
                            type="button"
                            title="复制"
                            onClick={() => handleCopy(row.label, row.value)}
                            className="shrink-0 cursor-pointer text-muted-foreground hover:text-foreground"
                          >
                            {copiedKey === row.label ? (
                              <IconCheck className="size-3.5 text-emerald-500" />
                            ) : (
                              <IconCopy className="size-3.5" />
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>

    <Dialog
      open={deleteConfirmOpen && Boolean(record)}
      onOpenChange={(next) => {
        if (!busyDelete) setDeleteConfirmOpen(next)
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>确认删除该条记录？</DialogTitle>
          <DialogDescription>
            {record?.outputRelPath?.startsWith('outputs/') || onDeleteCustom
              ? '将永久删除该条生成记录及对应的本地输出文件，此操作不可撤销。'
              : '将从生成历史中移除该条记录（不影响项目内原有素材），此操作不可撤销。'}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            variant="secondary"
            disabled={busyDelete}
            onClick={() => setDeleteConfirmOpen(false)}
          >
            取消
          </Button>
          <Button
            variant="destructive"
            disabled={busyDelete || !record}
            onClick={() => {
              if (record) void handleDelete(record)
            }}
          >
            <IconTrash />
            {busyDelete ? '删除中…' : '确认删除'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </>
  )
}
