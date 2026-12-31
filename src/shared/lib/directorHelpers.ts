import type {
  DirectorAsset,
  DirectorAssetKind,
  DirectorAudioTrack,
  DirectorAudioTrackRole,
  DirectorMentionItem,
  DirectorPipelineConfig,
  DirectorProject,
  DirectorQualityPreset,
  DirectorShot,
  DirectorShotMode,
  DirectorShotTake
} from '@/shared/types/director'

export const ASPECT_RATIO_OPTIONS: Array<{ value: string; label: string; ratio: [number, number] | null }> = [
  { value: '16:9', label: '16:9 横屏电影', ratio: [16, 9] },
  { value: '9:16', label: '9:16 竖屏短剧', ratio: [9, 16] },
  { value: '1:1', label: '1:1 方形画幅', ratio: [1, 1] },
  { value: '4:3', label: '4:3 标准画幅', ratio: [4, 3] },
  { value: '3:4', label: '3:4 竖版画幅', ratio: [3, 4] },
  { value: '3:2', label: '3:2 经典胶片', ratio: [3, 2] },
  { value: '2:3', label: '2:3 竖版海报', ratio: [2, 3] },
  { value: '4:5', label: '4:5 社媒竖图', ratio: [4, 5] },
  { value: '5:4', label: '5:4 经典画幅', ratio: [5, 4] },
  { value: '21:9', label: '21:9 超宽银幕', ratio: [21, 9] },
  { value: 'custom', label: '自定义宽高', ratio: null }
]

export const SHOT_MODE_OPTIONS: Array<{
  value: DirectorShotMode
  label: string
  short: string
  hint: string
}> = [
  { value: 't2v', label: '文生视频', short: '文生', hint: '纯文字描述生成带原生立体声的镜头' },
  { value: 'i2v', label: '图生视频', short: '图生', hint: '锁定首帧图像自然延展动态' },
  { value: 'fl2v', label: '首尾帧', short: '首尾帧', hint: '锁定首帧与尾帧实现精准过渡' },
  { value: 'r2v', label: '参考主体', short: '参考主体', hint: '挂载角色/场景/音色，输入 @ 精准调用' },
  { value: 'v2v', label: '视频重绘', short: '视频重绘', hint: '基于源视频重绘风格、换装或局部重绘' },
  { value: 'rv2v', label: '参考改视频', short: '参考改视', hint: '结合源视频与角色/物体参考图换人换物' }
]

export const QUALITY_PRESETS: Array<{
  key: Exclude<DirectorQualityPreset, 'custom'>
  label: string
  short: string
  desc: string
  badge: string
  summary: string
  patch: Partial<DirectorPipelineConfig>
}> = [
  {
    key: 'turbo_draft',
    label: '极速样片',
    short: '极速',
    desc: '4–6 步蒸馏极速出片，高还原度验证构图、运镜与对白节奏',
    badge: '快',
    summary: '极速加速 · CFG 1.0',
    patch: {
      preset: 'turbo_draft',
      steps: 6,
      cfg: 1.0,
      sampler: 'lcm',
      useTurboLora: true,
      turboStrength: 1.0,
      turboEngine: 'auto',
      spectralMode: 'off',
      stepCache: 'off',
      upscaler: 'none',
      latentUpscaler: 'none',
      codecOpsd: false
    }
  },
  {
    key: 'spectral_fast',
    label: '细节增强',
    short: '增强',
    desc: '20 步原版权重 + 多步特征缓存，兼顾速度、参考还原与清晰质感',
    badge: '匀',
    summary: '20步 · CFG 1.0 · LiteCa',
    patch: {
      preset: 'spectral_fast',
      steps: 20,
      cfg: 1.0,
      sampler: 'res_multistep',
      useTurboLora: false,
      turboStrength: 0,
      turboEngine: 'auto',
      spectralMode: 'off',
      stepCache: 'liteca',
      upscaler: 'none',
      latentUpscaler: 'none',
      codecOpsd: false
    }
  },
  {
    key: 'standard',
    label: '标准成片',
    short: '标准',
    desc: '22 步原版满血采样 + 稳定引导，强文本遵循、光影与动态最稳',
    badge: '稳',
    summary: '22步 · CFG 3.5 · 稳定引导',
    patch: {
      preset: 'standard',
      steps: 22,
      cfg: 3.5,
      sampler: 'euler',
      useTurboLora: false,
      turboStrength: 0,
      turboEngine: 'auto',
      spectralMode: 'off',
      stepCache: 'off',
      upscaler: 'none',
      latentUpscaler: 'none',
      codecOpsd: false
    }
  },
  {
    key: 'master_vsr',
    label: '2x 超清母带',
    short: '2x超清',
    desc: '20 步稳定引导出片后联动 RelayVSR 2x 超清放大，保留立体声音轨',
    badge: '2x',
    summary: '20步 · CFG 3.0 · 2x超清',
    patch: {
      preset: 'master_vsr',
      steps: 20,
      cfg: 3.0,
      sampler: 'euler',
      useTurboLora: false,
      turboStrength: 0,
      turboEngine: 'auto',
      spectralMode: 'off',
      stepCache: 'off',
      upscaler: 'relayvsr',
      latentUpscaler: 'none',
      codecOpsd: false
    }
  }
]

/** 根据当前管线核心参数自动判断是否匹配某一内置模式，若用户已手动调整则归类为 custom（自定义） */
export function detectMatchingPreset(pipe: DirectorPipelineConfig): DirectorQualityPreset {
  const effLatent = pipe.latentUpscaler || 'none'
  const effTurboEngine = pipe.turboEngine || 'auto'
  const effCodecOpsd = Boolean(pipe.codecOpsd)
  for (const preset of QUALITY_PRESETS) {
    const p = preset.patch
    const sameTurbo = Boolean(pipe.useTurboLora) === Boolean(p.useTurboLora)
    const sameTurboEngine = !pipe.useTurboLora || effTurboEngine === (p.turboEngine || 'auto')
    const sameTurboStrength =
      !pipe.useTurboLora || Math.abs((pipe.turboStrength ?? 1.0) - (p.turboStrength ?? 1.0)) < 0.02
    const sameSteps = pipe.steps === p.steps
    const sameCfg = Math.abs((pipe.useTurboLora ? 1.0 : pipe.cfg) - (p.cfg ?? 1.0)) < 0.05
    const sameSampler = pipe.sampler === p.sampler
    const sameSpectral = (pipe.spectralMode || 'off') === (p.spectralMode || 'off')
    const sameCache = (pipe.stepCache || 'off') === (p.stepCache || 'off')
    const sameUp = (pipe.upscaler || 'none') === (p.upscaler || 'none')
    const sameLatent = effLatent === (p.latentUpscaler || 'none')
    const sameCodecOpsd = effCodecOpsd === Boolean(p.codecOpsd)
    if (
      sameTurbo &&
      sameTurboEngine &&
      sameTurboStrength &&
      sameSteps &&
      sameCfg &&
      sameSampler &&
      sameSpectral &&
      sameCache &&
      sameUp &&
      sameLatent &&
      sameCodecOpsd
    ) {
      return preset.key
    }
  }
  return 'custom'
}

export const DIRECTOR_CAMERA_CHIPS: Array<{ label: string; text: string }> = [
  { label: '缓慢推镜', text: '镜头平稳缓慢推进，电影级稳定运镜' },
  { label: '环绕镜头', text: '镜头柔和环绕主体移动，光影层次流转' },
  { label: '固定特写', text: '稳定固定机位特写，微表情细腻自然' },
  { label: '手持跟拍', text: '轻度电影手持跟拍，临场呼吸感' },
  { label: '自然对白', text: '人物自然开口说话，口型精准同步，情绪饱满' },
  { label: '纯净无字', text: '全程无背景音乐、无字幕、无任何文字水印' }
]

export const DIALOGUE_LANGUAGES = [
  { value: 'Chinese', label: '中文' },
  { value: 'English', label: '英文' },
  { value: 'Japanese', label: '日语' },
  { value: 'Korean', label: '韩语' }
] as const

export function buildDialogueSnippet(speaker: string, language: string, line: string): string {
  const cleanLine = line.trim()
  if (!cleanLine) return ''
  return `(${speaker}) <d>[${language}] ${cleanLine}</d>`
}

export const PROJECT_TEMPLATES: Array<{
  key: 'comic_r2v' | 'cinema_fl2v' | 'vertical_short' | 'blank'
  label: string
  desc: string
}> = [
  { key: 'comic_r2v', label: '角色多镜（参考主体）', desc: '预置双分镜与共享角色库，适合连续剧情短片' },
  { key: 'cinema_fl2v', label: '首尾帧电影转场', desc: '双首尾帧分镜衔接，适合高可控视觉转场' },
  { key: 'vertical_short', label: '竖屏短剧（9:16）', desc: '竖屏画幅开箱即用，适配短视频平台' },
  { key: 'blank', label: '空白视频工程', desc: '单镜自由起步，按需混搭所有模式' }
]

/** 单镜头支持的最大时长（秒），对应 24fps 下 736 帧（30.67s，17k+5 对齐） */
export const MAX_SHOT_DURATION_SEC = 30
/** 超过 15 秒后自动开启滑窗长镜（恒定显存） */
export const AUTO_WINDOW_THRESHOLD_SEC = 15

/** MiniMax-H3 官方 17k + 5 帧对齐 */
export function snapMinimaxFrames(durationSec: number, fps = 24): number {
  const sec = Math.max(0.5, Math.min(MAX_SHOT_DURATION_SEC, Number(durationSec) || 5))
  const rate = Math.max(1, Number(fps) || 24)
  const n = Math.max(5, Math.round(sec * rate))
  const rem = (5 + 17 - (n % 17)) % 17
  return Math.min(736, n + rem)
}

export function framesToSeconds(frames: number, fps = 24): number {
  const rate = Math.max(1, Number(fps) || 24)
  return Number((Math.max(1, frames) / rate).toFixed(2))
}

export function computeCanvasDimensions(
  aspectRatio: string,
  megapixels: number,
  customWidth = 864,
  customHeight = 480
): { width: number; height: number } {
  const opt = ASPECT_RATIO_OPTIONS.find((o) => o.value === aspectRatio)
  if (!opt || !opt.ratio) {
    const w = Math.max(256, Math.round((Number(customWidth) || 864) / 32) * 32)
    const h = Math.max(256, Math.round((Number(customHeight) || 480) / 32) * 32)
    return { width: w, height: h }
  }
  const [rw, rh] = opt.ratio
  const mp = Math.max(0.2, Math.min(2.5, Number(megapixels) || 0.45))
  const scale = Math.sqrt((mp * 1_000_000) / (rw * rh))
  const width = Math.max(256, Math.round((rw * scale) / 32) * 32)
  const height = Math.max(256, Math.round((rh * scale) / 32) * 32)
  return { width, height }
}

/** 静帧尺寸计算（支持 1K / 2K / 4K / 8MP / 16MP H3-Image，32 像素对齐） */
export function computeImageDimensions(
  aspectRatio: string,
  megapixels: number,
  customWidth = 1024,
  customHeight = 1024
): { width: number; height: number } {
  const opt = ASPECT_RATIO_OPTIONS.find((o) => o.value === aspectRatio)
  if (!opt || !opt.ratio) {
    const w = Math.max(256, Math.round((Number(customWidth) || 1024) / 32) * 32)
    const h = Math.max(256, Math.round((Number(customHeight) || 1024) / 32) * 32)
    return { width: w, height: h }
  }
  const [rw, rh] = opt.ratio
  const mp = Math.max(0.5, Math.min(16.0, Number(megapixels) || 1.0))
  const scale = Math.sqrt((mp * 1_000_000) / (rw * rh))
  const width = Math.max(256, Math.round((rw * scale) / 32) * 32)
  const height = Math.max(256, Math.round((rh * scale) / 32) * 32)
  return { width, height }
}

export function formatTimecode(seconds: number, fps = 24): string {
  const s = Math.max(0, Number.isFinite(seconds) ? seconds : 0)
  const mins = Math.floor(s / 60)
  const secs = Math.floor(s % 60)
  const frames = Math.floor((s - Math.floor(s)) * Math.max(1, fps))
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(frames).padStart(2, '0')}`
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = bytes
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v.toFixed(i >= 3 ? 2 : i >= 2 ? 1 : 0)} ${units[i]}`
}

export function formatRelativeTime(timestampMs: number): string {
  if (!timestampMs) return ''
  const now = Date.now()
  const diffSec = Math.max(0, Math.floor((now - timestampMs) / 1000))
  if (diffSec < 60) return '刚刚'
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`
  const d = new Date(timestampMs)
  const pad = (n: number) => String(n).padStart(2, '0')
  const sameYear = d.getFullYear() === new Date(now).getFullYear()
  if (sameYear) {
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  }
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function createShotId(): string {
  return `shot_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
}

export function createAssetId(): string {
  return `asset_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
}

export function createAudioTrackId(): string {
  return `atrk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
}

export function createAudioClipId(): string {
  return `aclp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
}

export const AUDIO_TRACK_ROLE_META: Record<
  DirectorAudioTrackRole,
  { label: string; short: string; defaultName: string }
> = {
  sfx: { label: '音效或配乐轨', short: '音频', defaultName: '音效或配乐轨' },
  voice: { label: '音效或配乐轨', short: '音频', defaultName: '音效或配乐轨' },
  bgm: { label: '音效或配乐轨', short: '音频', defaultName: '音效或配乐轨' }
}

export function createAudioTrack(
  role: DirectorAudioTrackRole,
  index: number,
  customName?: string
): DirectorAudioTrack {
  return {
    id: createAudioTrackId(),
    name: customName || `音效或配乐轨 ${index}`,
    role: role || 'sfx',
    volume: 1.0,
    muted: false,
    solo: false,
    locked: false,
    clips: []
  }
}

/** 检查某个相对路径是否仍在工程的任意位置（剧组资产 / 分镜 / 音轨片段）被引用，用于删除锚点安全清理 */
export function isProjectRelPathReferenced(project: DirectorProject, relPath: string): boolean {
  if (!relPath) return false
  const norm = relPath.trim().replace(/\\/g, '/')
  const eq = (p?: string | null) => Boolean(p && p.trim().replace(/\\/g, '/') === norm)

  if (
    project.shared.images.some((a) => eq(a.relPath)) ||
    project.shared.videos.some((a) => eq(a.relPath)) ||
    project.shared.audios.some((a) => eq(a.relPath))
  ) {
    return true
  }
  if (project.sourceTimeline.clips.some((c) => eq(c.relPath))) return true
  for (const s of project.shots) {
    if (
      eq(s.startFrame?.relPath) ||
      eq(s.endFrame?.relPath) ||
      eq(s.maskRelPath) ||
      eq(s.controlRelPath) ||
      s.refs.some((a) => eq(a.relPath)) ||
      s.refVideos.some((a) => eq(a.relPath)) ||
      s.refAudios.some((a) => eq(a.relPath)) ||
      s.remakePins.some((p) => eq(p.relPath)) ||
      s.takes.some((t) => eq(t.relPath) || eq(t.thumbRelPath) || eq(t.sourceRelPath))
    ) {
      return true
    }
  }
  for (const t of project.audioTracks || []) {
    if (t.clips.some((c) => eq(c.relPath))) return true
  }
  return false
}

export function createEmptyShot(index: number, mode: DirectorShotMode = 'r2v', prompt = ''): DirectorShot {
  return {
    id: createShotId(),
    title: `分镜 ${String(index).padStart(2, '0')}`,
    mode,
    prompt,
    durationSec: 5.0,
    trimStartSec: 0,
    trimEndSec: 0,
    seed: null,
    startFrame: null,
    endFrame: null,
    refs: [],
    refVideos: [],
    refAudios: [],
    sourceStartSec: null,
    sourceEndSec: null,
    remakeEnabled: false,
    remakeMode: 'swap',
    remakePins: [],
    controlRelPath: null,
    controlStrength: 0.85,
    controlStart: 0,
    controlEnd: 1,
    continuityFromPrev: index > 1,
    continuityOverlap: 22,
    continuityRedraw: 0.1,
    dubMode: false,
    maskRelPath: null,
    maskFeather: 12,
    maskGrow: 0,
    maskDenoise: 0.85,
    facefix: false,
    refmodId: null,
    refmodStrength: 1.0,
    audioOverride: false,
    audioMode: 'generate',
    refImageSize: 'match',
    loras: [],
    selectedForRun: true,
    takes: [],
    activeTakeId: null
  }
}

export function getActiveShotTake(shot: DirectorShot | null | undefined): DirectorShotTake | null {
  if (!shot || !Array.isArray(shot.takes) || !shot.takes.length) return null
  if (shot.activeTakeId) {
    const matched = shot.takes.find((t) => t.id === shot.activeTakeId)
    if (matched) return matched
  }
  return shot.takes[0] || null
}

export interface ShotTrimBounds {
  /** 原始媒体完整时长（已出片时为当前激活成片总时长，未出片时为计划时长） */
  sourceDur: number
  /** 开头已裁剪秒数（>= 0） */
  trimStart: number
  /** 结尾已裁剪秒数（>= 0） */
  trimEnd: number
  /** 时间轴上实际生效的可见/播放/导出时长（>= 0.2，且严格不超过原片） */
  visibleDur: number
  /** 是否存在有效首尾裁剪 */
  isTrimmed: boolean
}

export function getShotTrimBounds(shot: DirectorShot | null | undefined): ShotTrimBounds {
  if (!shot) {
    return { sourceDur: 5, trimStart: 0, trimEnd: 0, visibleDur: 5, isTrimmed: false }
  }
  const activeTake = getActiveShotTake(shot)
  const hasTakeDur = Boolean(
    activeTake && Number.isFinite(activeTake.durationSec) && (activeTake.durationSec as number) >= 0.2
  )
  const sourceDur = hasTakeDur
    ? Number(activeTake!.durationSec)
    : Math.max(0.4, Number(shot.durationSec) || 5)
  if (!hasTakeDur) {
    return { sourceDur, trimStart: 0, trimEnd: 0, visibleDur: sourceDur, isTrimmed: false }
  }
  const minVisible = Math.min(0.2, sourceDur)
  const rawStart = Math.max(0, Number(shot.trimStartSec) || 0)
  const trimStart = Math.min(rawStart, Math.max(0, sourceDur - minVisible))
  const rawEnd = Math.max(0, Number(shot.trimEndSec) || 0)
  const trimEnd = Math.min(rawEnd, Math.max(0, sourceDur - trimStart - minVisible))
  const visibleDur = Math.max(minVisible, Number((sourceDur - trimStart - trimEnd).toFixed(3)))
  return {
    sourceDur,
    trimStart: Number(trimStart.toFixed(3)),
    trimEnd: Number(trimEnd.toFixed(3)),
    visibleDur,
    isTrimmed: trimStart > 0.01 || trimEnd > 0.01
  }
}

/**
 * 计算分镜在时间轴上的实际占位时长：
 * - 尚未生成过成片（无 activeTake）：跟随右侧预期时长 shot.durationSec 实时变化；
 * - 已经生成过成片（有 activeTake）：按当前激活成片的实际长度扣除首尾非破坏性裁剪后展示。
 */
export function getShotTimelineDuration(shot: DirectorShot | null | undefined): number {
  return getShotTrimBounds(shot).visibleDur
}

export function officialTagForAsset(kind: DirectorAssetKind, slotNumber: number): string {
  if (kind === 'video') return `<Video ${slotNumber}>`
  if (kind === 'audio') return `<Audio ${slotNumber}>`
  return `<Picture ${slotNumber}>`
}

export function defaultPrefixForKind(kind: DirectorAssetKind): string {
  if (kind === 'video') return '视'
  if (kind === 'audio') return '音'
  return '图'
}

const TAG_TOKEN_RE = /<(Picture|Video|Audio)\s+(\d+)\s*>/gi

export const MAX_SHOT_REF_LIMITS: Record<DirectorAssetKind, number> = {
  image: 9,
  video: 3,
  audio: 3
}

const KIND_LABELS: Record<DirectorAssetKind, string> = {
  image: '图片',
  video: '视频',
  audio: '音频'
}

export function parseMediaTag(tag: string): { kind: DirectorAssetKind; slotIndex: number; slotNumber: number } | null {
  const m = (tag || '').trim().match(/^<(Picture|Video|Audio)\s+(\d+)\s*>$/i)
  if (!m) return null
  const rawKind = m[1].toLowerCase()
  const kind: DirectorAssetKind = rawKind === 'video' ? 'video' : rawKind === 'audio' ? 'audio' : 'image'
  const slotNumber = Number(m[2])
  if (!Number.isFinite(slotNumber) || slotNumber < 1) return null
  return { kind, slotIndex: slotNumber - 1, slotNumber }
}

export function extractMentionedSlotIndices(text: string): Record<DirectorAssetKind, Set<number>> {
  const result: Record<DirectorAssetKind, Set<number>> = {
    image: new Set<number>(),
    video: new Set<number>(),
    audio: new Set<number>()
  }
  const source = text || ''
  TAG_TOKEN_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = TAG_TOKEN_RE.exec(source)) !== null) {
    const rawKind = m[1].toLowerCase()
    const kind: DirectorAssetKind = rawKind === 'video' ? 'video' : rawKind === 'audio' ? 'audio' : 'image'
    const num = Number(m[2])
    if (Number.isFinite(num) && num >= 1) {
      result[kind].add(num - 1)
    }
  }
  return result
}

export interface ShotKindRefUsage {
  activeSlots: Set<number>
  sharedSlots: Set<number>
  localSlots: Set<number>
  count: number
  limit: number
  remaining: number
}

export function getShotActiveRefUsage(
  project: DirectorProject | null,
  shot: DirectorShot | null
): Record<DirectorAssetKind, ShotKindRefUsage> {
  const combinedPrompt = `${project?.shared?.commonEnabled ? project?.shared?.commonPrompt || '' : ''}\n${shot?.prompt || ''}`
  const mentioned = extractMentionedSlotIndices(combinedPrompt)

  const calc = (kind: DirectorAssetKind): ShotKindRefUsage => {
    const sharedList =
      (kind === 'image'
        ? project?.shared?.images
        : kind === 'video'
          ? project?.shared?.videos
          : project?.shared?.audios) || []
    const localList = (kind === 'image' ? shot?.refs : kind === 'video' ? shot?.refVideos : shot?.refAudios) || []

    const sharedSlots = new Set<number>()
    let cursor = 0
    for (const a of sharedList) {
      if (!a?.relPath) continue
      const idx = Number.isFinite(a.slotIndex) ? a.slotIndex : cursor
      cursor = Math.max(cursor, idx + 1)
      if (idx >= 0 && mentioned[kind].has(idx)) {
        sharedSlots.add(idx)
      }
    }

    const localSlots = new Set<number>()
    let localCursor = cursor
    for (const a of localList) {
      if (!a?.relPath) continue
      const idx = Number.isFinite(a.slotIndex) ? a.slotIndex : localCursor
      localCursor = Math.max(localCursor, idx + 1)
      if (idx >= 0) {
        localSlots.add(idx)
      }
    }

    const activeSlots = new Set<number>([...sharedSlots, ...localSlots])
    const limit = MAX_SHOT_REF_LIMITS[kind]
    return {
      activeSlots,
      sharedSlots,
      localSlots,
      count: activeSlots.size,
      limit,
      remaining: Math.max(0, limit - activeSlots.size)
    }
  }

  return {
    image: calc('image'),
    video: calc('video'),
    audio: calc('audio')
  }
}

export function getShotActiveSlotNumbers(
  project: DirectorProject | null,
  shot: DirectorShot | null
): Record<DirectorAssetKind, Map<number, number>> {
  const result: Record<DirectorAssetKind, Map<number, number>> = {
    image: new Map<number, number>(),
    video: new Map<number, number>(),
    audio: new Map<number, number>()
  }
  if (!project) return result

  if (shot) {
    const usage = getShotActiveRefUsage(project, shot)
    for (const kind of ['image', 'video', 'audio'] as const) {
      const sorted = Array.from(usage[kind].activeSlots).sort((a, b) => a - b)
      sorted.forEach((slotIdx, i) => result[kind].set(slotIdx, i + 1))
    }
    return result
  }

  const mentioned = extractMentionedSlotIndices(project.shared?.commonPrompt || '')
  for (const kind of ['image', 'video', 'audio'] as const) {
    const sharedList =
      (kind === 'image'
        ? project.shared?.images
        : kind === 'video'
          ? project.shared?.videos
          : project.shared?.audios) || []
    const valid = new Set<number>()
    sharedList.forEach((a, i) => {
      if (!a?.relPath) return
      const idx = Number.isFinite(a.slotIndex) ? a.slotIndex : i
      if (mentioned[kind].has(idx)) valid.add(idx)
    })
    Array.from(valid)
      .sort((a, b) => a - b)
      .forEach((slotIdx, i) => result[kind].set(slotIdx, i + 1))
  }
  return result
}

export function buildMentionCatalog(
  project: DirectorProject | null,
  shot: DirectorShot | null,
  mediaUrlBuilder: (relPath: string) => string
): DirectorMentionItem[] {
  if (!project) return []
  const itemsByKey = new Map<string, DirectorMentionItem>()
  const activeNums = getShotActiveSlotNumbers(project, shot)

  const pushAssets = (assets: DirectorAsset[] | undefined, kind: DirectorAssetKind, scope: 'shared' | 'shot', startOffset: number) => {
    let cursor = startOffset
    for (const a of assets || []) {
      if (!a?.relPath) continue
      const slotIndex = Number.isFinite(a.slotIndex) ? a.slotIndex : cursor
      const slotNumber = slotIndex + 1
      cursor = Math.max(cursor, slotIndex + 1)
      const tag = officialTagForAsset(kind, slotNumber)
      const prefix = defaultPrefixForKind(kind)
      const cleanAlias = (a.alias || '').trim()
      const fallbackName = kind === 'video' ? '参考视频' : kind === 'audio' ? '参考音色' : '参考图片'
      const pickerLabel = cleanAlias || fallbackName
      const activeNumber = activeNums[kind].get(slotIndex) ?? null
      const displayLabel =
        activeNumber != null
          ? cleanAlias
            ? `${prefix}${activeNumber}·${cleanAlias}`
            : `${prefix}${activeNumber}`
          : pickerLabel

      const thumbSrc =
        kind === 'image'
          ? mediaUrlBuilder(a.relPath)
          : a.thumbRelPath
            ? mediaUrlBuilder(a.thumbRelPath)
            : ''

      itemsByKey.set(`${kind}:${slotNumber}`, {
        id: a.id,
        kind,
        slotIndex,
        slotNumber,
        activeNumber,
        tag,
        alias: cleanAlias,
        pickerLabel,
        displayLabel,
        scope,
        thumbUrl: thumbSrc,
        relPath: a.relPath
      })
    }
    return cursor
  }

  const imgNext = pushAssets(project.shared?.images, 'image', 'shared', 0)
  const vidNext = pushAssets(project.shared?.videos, 'video', 'shared', 0)
  const audNext = pushAssets(project.shared?.audios, 'audio', 'shared', 0)

  if (shot) {
    pushAssets(shot.refs, 'image', 'shot', imgNext)
    pushAssets(shot.refVideos, 'video', 'shot', vidNext)
    pushAssets(shot.refAudios, 'audio', 'shot', audNext)
  }

  const orderWeight: Record<DirectorAssetKind, number> = { image: 0, video: 1, audio: 2 }
  return Array.from(itemsByKey.values()).sort((a, b) => {
    if (orderWeight[a.kind] !== orderWeight[b.kind]) return orderWeight[a.kind] - orderWeight[b.kind]
    return a.slotNumber - b.slotNumber
  })
}

export interface PromptTokenSegment {
  type: 'text' | 'mention'
  text: string
  kind?: DirectorAssetKind
  slotNumber?: number
  mention?: DirectorMentionItem | null
  missing?: boolean
}

export function tokenizePromptWithMentions(prompt: string, catalog: DirectorMentionItem[]): PromptTokenSegment[] {
  const source = prompt || ''
  const byTag = new Map<string, DirectorMentionItem>()
  for (const item of catalog) {
    byTag.set(`${item.kind}:${item.slotNumber}`, item)
  }

  const segments: PromptTokenSegment[] = []
  let lastIdx = 0
  TAG_TOKEN_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = TAG_TOKEN_RE.exec(source)) !== null) {
    if (m.index > lastIdx) {
      segments.push({ type: 'text', text: source.slice(lastIdx, m.index) })
    }
    const rawKind = m[1].toLowerCase()
    const kind: DirectorAssetKind = rawKind === 'video' ? 'video' : rawKind === 'audio' ? 'audio' : 'image'
    const slotNumber = Number(m[2]) || 1
    const found = byTag.get(`${kind}:${slotNumber}`) || null
    segments.push({
      type: 'mention',
      text: m[0],
      kind,
      slotNumber,
      mention: found,
      missing: !found
    })
    lastIdx = m.index + m[0].length
  }
  if (lastIdx < source.length) {
    segments.push({ type: 'text', text: source.slice(lastIdx) })
  }
  return segments
}

function removeTagOccurrencesOnce(source: string, tags?: string[]): string {
  if (!source || !tags?.length) return source
  let next = source
  for (const tag of tags) {
    const idx = next.toLowerCase().indexOf(tag.toLowerCase())
    if (idx >= 0) {
      next = next.slice(0, idx) + next.slice(idx + tag.length)
    }
  }
  return next
}

export function checkCanInsertMentionForShot(
  project: DirectorProject | null,
  shot: DirectorShot | null,
  tag: string,
  pendingTags?: string[],
  replacedTags?: string[]
): { ok: boolean; reason?: string } {
  const parsed = parseMediaTag(tag)
  if (!parsed || !project) return { ok: true }
  const effectiveShot =
    shot && replacedTags?.length
      ? { ...shot, prompt: removeTagOccurrencesOnce(shot.prompt || '', replacedTags) }
      : shot
  const usage = getShotActiveRefUsage(project, effectiveShot)[parsed.kind]
  const active = new Set<number>(usage.activeSlots)
  for (const pt of pendingTags || []) {
    const p = parseMediaTag(pt)
    if (p && p.kind === parsed.kind) active.add(p.slotIndex)
  }
  if (active.has(parsed.slotIndex)) return { ok: true }
  if (active.size >= usage.limit) {
    const label = KIND_LABELS[parsed.kind]
    return {
      ok: false,
      reason: `全局 + 当前分镜${label}引用已达上限（${active.size}/${usage.limit}），无法继续添加`
    }
  }
  return { ok: true }
}

export function checkCanInsertMentionForGlobal(
  project: DirectorProject | null,
  activeShot: DirectorShot | null,
  tag: string,
  pendingTags?: string[],
  replacedTags?: string[]
): { ok: boolean; reason?: string } {
  const parsed = parseMediaTag(tag)
  if (!parsed || !project) return { ok: true }
  const label = KIND_LABELS[parsed.kind]
  const limit = MAX_SHOT_REF_LIMITS[parsed.kind]

  const effectiveCommonPrompt = replacedTags?.length
    ? removeTagOccurrencesOnce(project.shared.commonPrompt || '', replacedTags)
    : project.shared.commonPrompt || ''

  // 即使当前临时关闭了全局开关，也按启用状态校验，避免打开开关时突破模型上限
  const effectiveProject: DirectorProject = {
    ...project,
    shared: { ...project.shared, commonEnabled: true, commonPrompt: effectiveCommonPrompt }
  }

  const shotsToCheck: DirectorShot[] = []
  if (activeShot) shotsToCheck.push(activeShot)
  for (const sh of project.shots) {
    if (!activeShot || sh.id !== activeShot.id) shotsToCheck.push(sh)
  }

  if (shotsToCheck.length === 0) {
    const mentioned = extractMentionedSlotIndices(effectiveProject.shared.commonPrompt || '')[parsed.kind]
    const slots = new Set<number>(mentioned)
    for (const pt of pendingTags || []) {
      const p = parseMediaTag(pt)
      if (p && p.kind === parsed.kind) slots.add(p.slotIndex)
    }
    if (slots.has(parsed.slotIndex)) return { ok: true }
    if (slots.size >= limit) {
      return {
        ok: false,
        reason: `全局${label}引用已达上限（${slots.size}/${limit}），无法继续添加`
      }
    }
    return { ok: true }
  }

  for (const sh of shotsToCheck) {
    const usage = getShotActiveRefUsage(effectiveProject, sh)[parsed.kind]
    const slots = new Set<number>(usage.activeSlots)
    for (const pt of pendingTags || []) {
      const p = parseMediaTag(pt)
      if (p && p.kind === parsed.kind) slots.add(p.slotIndex)
    }
    if (slots.has(parsed.slotIndex)) continue
    if (slots.size >= usage.limit) {
      const isCurrent = Boolean(activeShot && sh.id === activeShot.id)
      return {
        ok: false,
        reason: isCurrent
          ? `全局 + 当前分镜${label}引用已达上限（${slots.size}/${usage.limit}），无法继续添加`
          : `添加后「${sh.title}」的${label}引用将超出上限（${usage.limit}），无法继续添加`
      }
    }
  }
  return { ok: true }
}

/** 校验开启全局风格前缀后是否会导致任意分镜超出 9图 / 3视 / 3音 引用上限 */
export function validateCommonPromptEnable(
  project: DirectorProject | null
): { ok: boolean; reason?: string } {
  if (!project) return { ok: true }
  const effectiveProject: DirectorProject = {
    ...project,
    shared: { ...project.shared, commonEnabled: true }
  }
  for (const sh of project.shots) {
    const usage = getShotActiveRefUsage(effectiveProject, sh)
    for (const kind of ['image', 'video', 'audio'] as const) {
      if (usage[kind].count > usage[kind].limit) {
        return {
          ok: false,
          reason: `开启后「${sh.title}」的${KIND_LABELS[kind]}引用将达到 ${usage[kind].count}/${usage[kind].limit}（超出上限），请先减少该分镜或全局中的${KIND_LABELS[kind]}引用`
        }
      }
    }
  }
  return { ok: true }
}

/** 为项目公共素材分配不与任何公共或分镜局部槽位冲突的 slotIndex */
export function getNextSlotIndexForProject(
  project: DirectorProject,
  kind: DirectorAssetKind,
  extraExisting: DirectorAsset[] = []
): number {
  const used = new Set<number>()
  const sharedList =
    kind === 'image'
      ? project.shared.images
      : kind === 'video'
        ? project.shared.videos
        : project.shared.audios
  for (const a of sharedList) used.add(a.slotIndex)
  for (const a of extraExisting) used.add(a.slotIndex)
  for (const sh of project.shots) {
    const localList =
      kind === 'image' ? sh.refs : kind === 'video' ? sh.refVideos : sh.refAudios
    for (const a of localList) used.add(a.slotIndex)
  }
  for (let i = 0; i < used.size + 4; i++) {
    if (!used.has(i)) return i
  }
  return used.size
}

export function getNextSlotIndex(existing: DirectorAsset[], offset = 0): number {
  const used = new Set(existing.map((a) => a.slotIndex))
  for (let i = offset; i < offset + existing.length + 2; i++) {
    if (!used.has(i)) return i
  }
  return offset + existing.length
}

export interface TakeCompareInfo {
  sourceRelPath: string
  leftKind: 'video' | 'image'
  leftLabel: string
  rightLabel: string
  compareKind: 'upscale' | 'repaint' | 'remake' | 'mask' | 'controlnet'
}

function isImageRelPath(relPath: string): boolean {
  return /\.(png|jpe?g|webp|bmp|gif)$/i.test(relPath.trim())
}

function upscaleRightLabel(preset?: string | null, model?: string | null): string {
  const low = `${preset || ''} ${model || ''}`.toLowerCase()
  if (low.includes('x4')) return '4x 超清后'
  if (low.includes('seedvr2-7b') || low.includes('7b')) return 'SeedVR2 7B 超清'
  if (low.includes('seedvr2')) return 'SeedVR2 超清'
  if (low.includes('taomate')) return 'RefVSR 超清'
  return '2x 超清后'
}

/** 获取已生成版本卡片上的精简类型标识（仅超清/重绘/蒙版/ControlNet 显示） */
export function getTakeTypeBadge(take: DirectorShotTake): string | null {
  if (take.compareKind === 'upscale' || take.preset?.startsWith('upscale:')) {
    const low = `${take.preset || ''} ${take.model || ''}`.toLowerCase()
    return low.includes('x4') ? '4x' : '2x'
  }
  if (take.compareKind === 'mask') return '蒙版'
  if (take.compareKind === 'remake') return '换装'
  if (take.compareKind === 'repaint') return '重绘'
  if (take.compareKind === 'controlnet') return 'CN'
  return null
}

/**
 * 解析当前选中版本片段的对比源信息：
 * - 仅当选中版本属于超清放大、视频重绘、人物替换/编辑、局部蒙版重绘或 ControlNet 结构控制时返回有效对比信息
 * - 纯文生视频 / 首尾帧图生视频 / 普通全能参考生成返回 null（不显示对比模式）
 */
export function resolveTakeCompareInfo(
  project: DirectorProject | null | undefined,
  shot: DirectorShot | null | undefined,
  take: DirectorShotTake | null | undefined
): TakeCompareInfo | null {
  if (!project || !shot || !take) return null

  const preset = take.preset || ''
  const isUpscaleTake = take.compareKind === 'upscale' || preset.startsWith('upscale:')

  const buildResult = (
    sourceRelPath: string,
    kind: TakeCompareInfo['compareKind']
  ): TakeCompareInfo | null => {
    const clean = sourceRelPath.trim()
    if (!clean || clean === take.relPath) return null
    const leftKind: 'video' | 'image' = isImageRelPath(clean) ? 'image' : 'video'
    if (kind === 'upscale') {
      return {
        sourceRelPath: clean,
        leftKind,
        leftLabel: '放大前原片',
        rightLabel: upscaleRightLabel(take.preset, take.model),
        compareKind: 'upscale'
      }
    }
    if (kind === 'mask') {
      return {
        sourceRelPath: clean,
        leftKind,
        leftLabel: leftKind === 'image' ? '蒙版原画布' : '蒙版重绘前',
        rightLabel: '蒙版重绘后',
        compareKind: 'mask'
      }
    }
    if (kind === 'remake') {
      return {
        sourceRelPath: clean,
        leftKind,
        leftLabel: '原始源视频',
        rightLabel: shot.remakeMode === 'edit' ? '视频编辑后' : '人物替换后',
        compareKind: 'remake'
      }
    }
    if (kind === 'controlnet') {
      return {
        sourceRelPath: clean,
        leftKind,
        leftLabel: leftKind === 'image' ? 'ControlNet 参考图' : 'ControlNet 参考视频',
        rightLabel: '结构控制成片',
        compareKind: 'controlnet'
      }
    }
    return {
      sourceRelPath: clean,
      leftKind,
      leftLabel: '重绘前原片',
      rightLabel: '视频重绘后',
      compareKind: 'repaint'
    }
  }

  // 1. 优先使用后端精确记录的对比原片路径
  if (take.sourceRelPath) {
    const kind: TakeCompareInfo['compareKind'] =
      isUpscaleTake
        ? 'upscale'
        : take.compareKind === 'mask'
          ? 'mask'
          : take.compareKind === 'remake'
            ? 'remake'
            : take.compareKind === 'controlnet'
              ? 'controlnet'
              : 'repaint'
    return buildResult(take.sourceRelPath, kind)
  }

  // 2. 兼容历史旧工程 Take（未记录 sourceRelPath 时的合理回退）
  if (isUpscaleTake) {
    const byId = take.sourceTakeId
      ? shot.takes.find((t) => t.id === take.sourceTakeId)
      : null
    const earlier =
      byId ||
      shot.takes.find(
        (t) =>
          t.id !== take.id &&
          !t.preset?.startsWith('upscale:') &&
          t.compareKind !== 'upscale' &&
          t.createdAt <= take.createdAt
      ) ||
      shot.takes.find(
        (t) =>
          t.id !== take.id &&
          !t.preset?.startsWith('upscale:') &&
          t.compareKind !== 'upscale'
      )
    return earlier ? buildResult(earlier.relPath, 'upscale') : null
  }

  const sourceClip = project.sourceTimeline.clips[0] || null
  if (shot.maskRelPath && !shot.dubMode) {
    const earlier = shot.takes.find(
      (t) => t.id !== take.id && t.createdAt < take.createdAt
    )
    if (earlier) return buildResult(earlier.relPath, 'mask')
    if (sourceClip && (shot.mode === 'v2v' || shot.mode === 'rv2v')) {
      return buildResult(sourceClip.relPath, 'mask')
    }
    if (shot.startFrame?.relPath) {
      return buildResult(shot.startFrame.relPath, 'mask')
    }
  }

  if ((shot.mode === 'v2v' || shot.mode === 'rv2v' || shot.remakeEnabled) && sourceClip) {
    return buildResult(sourceClip.relPath, shot.remakeEnabled ? 'remake' : 'repaint')
  }

  if (shot.controlRelPath && !shot.dubMode) {
    return buildResult(shot.controlRelPath, 'controlnet')
  }

  return null
}

export function parseScriptToShots(
  scriptText: string,
  defaultMode: DirectorShotMode,
  startNumber: number
): DirectorShot[] {
  const blocks = scriptText
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean)
  const lines =
    blocks.length > 1
      ? blocks
      : scriptText
          .split(/\n/)
          .map((l) => l.trim())
          .filter(Boolean)

  return lines.map((line, idx) => {
    const clean = line.replace(/^(镜头|分镜|Shot|Scene)\s*\d+\s*[:：.\-·]?\s*/i, '').trim() || line
    return createEmptyShot(startNumber + idx, defaultMode, clean)
  })
}
