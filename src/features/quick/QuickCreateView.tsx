// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  IconArrowUpRight,
  IconBolt,
  IconChevronDown,
  IconChevronUp,
  IconCloudUpload,
  IconColumns,
  IconDownload,
  IconFolderOpen,
  IconHistory,
  IconInfoCircle,
  IconLayersIntersect,
  IconLoader2,
  IconMovie,
  IconPhoto,
  IconPlayerStop,
  IconPlus,
  IconSparkles,
  IconTrash,
  IconUpload,
  IconVolume,
  IconVolumeOff,
  IconWand,
  IconX
} from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input, Textarea } from '@/components/ui/input'
import { Slider, Tabs, TabsList, TabsTrigger } from '@/components/ui/controls'
import { Progress, Switch } from '@/components/ui/primitives'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/menus'
import { BeforeAfterSlider } from '@/components/studio/BeforeAfterSlider'
import { HistoryAssetPickerModal } from '@/components/studio/HistoryAssetPickerModal'
import { MediaZoomViewer } from '@/components/studio/MediaZoomViewer'
import {
  GenerationDetailModal,
  quickItemToFallbackRecord
} from '@/features/history/GenerationDetailModal'
import { imageChoice, kitModels } from '@/features/kit/models'
import { PromptOptimizeButton } from '@/features/kit/KitUi'
import {
  MentionPromptEditor,
  openMediaLightbox,
  ShotReferenceSection,
  StudioImage,
  type MentionPromptEditorHandle,
  type SharedMentionItem,
  type SharedRefAssetItem
} from '@pixlab-studio/studio'
import {
  buildMediaUrl,
  buildThumbUrl,
  buildVideoPreviewUrl,
  isTauriRuntime,
  needsBrowserCompatVideo,
  telaApi,
  uploadBrowserFiles
} from '@/shared/lib/telaBridge'
import { parseStudioRoute, syncStudioUrl } from '@/shared/lib/studioRouter'
import {
  readLocalJson,
  sanitizePersistedPath,
  sanitizePersistedPathList,
  writeLocalJson
} from '@/shared/lib/studioStorage'
import {
  AUTO_WINDOW_THRESHOLD_SEC,
  formatRelativeTime,
  MAX_SHOT_DURATION_SEC,
  officialTagForAsset,
  QUALITY_PRESETS,
  snapMinimaxFrames
} from '@/shared/lib/directorHelpers'
import { useStudioStore } from '@/stores/useStudioStore'
import type {
  DirectorAssetKind,
  DirectorQualityPreset,
  GenerationRecord,
  HistoryAssetItem,
  QuickOutputItem,
  QuickUpscaleOptions,
  QuickVideoRefMode
} from '@/shared/types/director'
import { cn } from '@/lib/utils'

type QuickMode = 'video' | 'image' | 'upscale'

const QUICK_ITEM_MIME = 'application/x-tela-quick-item'
const QUICK_DRAFT_STORAGE_KEY = 'tela-studio:quick-draft:v1'

interface QuickDraftStorage {
  tab?: QuickMode
  selectedId?: string | null
  recentCollapsed?: boolean
  vidPrompt?: string
  vidRatio?: string
  vidDuration?: number
  vidPreset?: DirectorQualityPreset
  vidTurboEngine?: 'auto' | 'anyflow2' | 'pih3_4step' | 'pih3_2step' | 'fasth3'
  vidLatentUpscale?: boolean
  vidCodecOpsd?: boolean
  vidSeed?: string
  vidAudio?: 'generate' | 'mute'
  vidRefMode?: QuickVideoRefMode
  firstFramePath?: string | null
  lastFramePath?: string | null
  refPaths?: string[]
  refVideoPaths?: string[]
  refAudioPaths?: string[]
  imgMode?: 'generate' | 'edit'
  imgModel?: 'auto' | 'h3_image' | 'ideogram'
  imgPrompt?: string
  imgRatio?: string
  imgMp?: number
  imgSrcPath?: string | null
  imgRefPaths?: string[]
  imgSnapback?: boolean
  imgSecondPass?: boolean
  imgSecondPassScale?: number
  imgSecondPassDenoise?: number
  imgSecondPassSteps?: number
  imgSeed?: string
  upMediaMode?: 'image' | 'video'
  upImageSourcePath?: string | null
  upVideoSourcePath?: string | null
  upscaler?: 'relayvsr' | 'relayvsr-x4' | 'seedvr2' | 'seedvr2-7b' | 'taomate_refvsr'
  upScale?: number
  upColorFix?: 'lab' | 'wavelet' | 'adain' | 'off'
  upNoise?: number
  upTile?: number
  upTileOverlap?: number
  upBatch?: number
  upOverlap?: number
  upDetail?: number
  upInterval?: number
  upPrompt?: string
  upDenoise?: number
  upSteps?: 1 | 2
  upSeed?: string
}

function isImagePath(p?: string | null): boolean {
  return Boolean(p && /\.(png|jpe?g|webp|bmp)$/i.test(p.trim()))
}

function parseOptionalSeed(raw: string): number | null {
  const n = Number(raw.trim())
  return Number.isInteger(n) && n > 0 ? n : null
}

interface QuickRatioOption {
  value: string
  /** 光学平衡后的整数像素框尺寸，保证不同画幅一目了然且无亚像素模糊 */
  iconW: number
  iconH: number
}

const QUICK_RATIO_OPTIONS: QuickRatioOption[] = [
  { value: '16:9', iconW: 17, iconH: 10 },
  { value: '9:16', iconW: 10, iconH: 17 },
  { value: '1:1', iconW: 13, iconH: 13 },
  { value: '4:3', iconW: 16, iconH: 12 },
  { value: '3:4', iconW: 12, iconH: 16 },
  { value: '3:2', iconW: 17, iconH: 11 },
  { value: '2:3', iconW: 11, iconH: 17 },
  { value: '4:5', iconW: 12, iconH: 15 },
  { value: '5:4', iconW: 15, iconH: 12 },
  { value: '21:9', iconW: 18, iconH: 8 }
]

const QUICK_RATIO_VALUES = new Set(QUICK_RATIO_OPTIONS.map((r) => r.value))

/** TELA 引擎各模态参考素材上限（对齐 native/src/models/h3/stages.h: k_max_guides=16, k_max_audio_refs=16） */
const QUICK_OMNI_LIMITS: Record<DirectorAssetKind, number> = {
  image: 16,
  video: 16,
  audio: 16
}

/** 底部「最近快速创作」抽屉收起 / 展开高度（确保单行缩略图 + 横向滚动条绝不出现纵向滚动或裁切） */
const RECENT_DRAWER_COLLAPSED_H = 40
const RECENT_DRAWER_EXPANDED_H = 160
const RECENT_DRAWER_MID_H = (RECENT_DRAWER_COLLAPSED_H + RECENT_DRAWER_EXPANDED_H) / 2
const RECENT_PAGE_SIZE = 24

const AspectRatioFrameIcon: React.FC<{ iconW: number; iconH: number; active: boolean }> = ({
  iconW,
  iconH,
  active
}) => (
  <span className="flex size-5 shrink-0 items-center justify-center" aria-hidden="true">
    <span
      style={{ width: `${iconW}px`, height: `${iconH}px` }}
      className={cn(
        'rounded-[2.5px] border-[1.5px] transition-colors',
        active ? 'border-current bg-current/18' : 'border-current/70 bg-current/6'
      )}
    />
  </span>
)

export const QuickCreateView: React.FC = () => {
  const doctor = useStudioStore((s) => s.doctor)
  const liveJobs = useStudioStore((s) => s.liveJobs)
  const historyRevision = useStudioStore((s) => s.historyRevision)
  const setHomeSection = useStudioStore((s) => s.setHomeSection)
  const promoteQuickItemToProject = useStudioStore((s) => s.promoteQuickItemToProject)
  const cancelRender = useStudioStore((s) => s.cancelRender)
  const clearJobError = useStudioStore((s) => s.clearJobError)
  const refreshEngineStatus = useStudioStore((s) => s.refreshEngineStatus)
  const quickPrefill = useStudioStore((s) => s.quickPrefill)
  const clearQuickPrefill = useStudioStore((s) => s.clearQuickPrefill)
  const pushToast = useStudioStore((s) => s.pushToast)

  const hasRelayvsr = Boolean(doctor?.inventory.hasRelayvsr)
  const hasRelayvsrX4 = Boolean(doctor?.inventory.hasRelayvsrX4)
  const hasSeedvr23b = Boolean(doctor?.inventory.hasSeedvr23b ?? doctor?.inventory.hasSeedvr2)
  const hasSeedvr27b = Boolean(doctor?.inventory.hasSeedvr27b)
  const hasTaomateRefvsr = Boolean(doctor?.inventory.hasTaomateRefvsr)
  const kitFiles = useMemo(() => doctor && kitModels(doctor.inventory), [doctor])
  const hasIdeogram = kitFiles?.ideogram.length === 0
  const hasH3Image = kitFiles?.h3.length === 0
  const hasAnyflow2 = Boolean(doctor?.inventory.hasAnyflow2)
  const hasPih34step = Boolean(doctor?.inventory.hasPih34step)
  const hasPih32step = Boolean(doctor?.inventory.hasPih32step)
  const hasFasth3 = Boolean(doctor?.inventory.hasFasth3)
  const hasCodecopsd = Boolean(doctor?.inventory.hasCodecopsd)
  const hasLatentUpscaler3d = Boolean(doctor?.inventory.hasLatentUpscaler3d)
  const anyUpscalerReady =
    hasRelayvsr || hasRelayvsrX4 || hasSeedvr23b || hasSeedvr27b || hasTaomateRefvsr
  const hasExtraTurboEngines = hasAnyflow2 || hasPih34step || hasPih32step || hasFasth3

  const savedDraft = useMemo(
    () => readLocalJson<QuickDraftStorage>(QUICK_DRAFT_STORAGE_KEY, {}),
    []
  )
  const initialUrlRoute = useMemo(() => parseStudioRoute(), [])
  const initialTab: QuickMode =
    initialUrlRoute.viewMode === 'home' &&
    initialUrlRoute.homeSection === 'quick' &&
    initialUrlRoute.quickTab
      ? initialUrlRoute.quickTab
      : savedDraft.tab === 'video' || savedDraft.tab === 'image' || savedDraft.tab === 'upscale'
        ? savedDraft.tab
        : doctor && !doctor.inventory.videoReady && (hasH3Image || hasIdeogram)
          ? 'image'
          : 'video'
  const initialUpMode: 'image' | 'video' =
    initialUrlRoute.viewMode === 'home' &&
    initialUrlRoute.homeSection === 'quick' &&
    initialUrlRoute.upscaleMode
      ? initialUrlRoute.upscaleMode
      : savedDraft.upMediaMode === 'video' || savedDraft.upMediaMode === 'image'
        ? savedDraft.upMediaMode
        : 'image'

  const [tab, setTab] = useState<QuickMode>(initialTab)
  const [history, setHistory] = useState<QuickOutputItem[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(
    typeof savedDraft.selectedId === 'string' ? savedDraft.selectedId : null
  )
  const [detailRecord, setDetailRecord] = useState<GenerationRecord | null>(null)
  const [historyPicker, setHistoryPicker] = useState<{
    target: 'firstFrame' | 'lastFrame' | 'omni' | 'imgSrc' | 'imgRefs' | 'upscale'
    allowedTypes: DirectorAssetKind[]
    defaultType?: 'all' | DirectorAssetKind
    multiple: boolean
    maxSelect: number
    title: string
  } | null>(null)
  const [compareOn, setCompareOn] = useState(false)
  const [busy, setBusy] = useState(false)
  const [recentCollapsed, setRecentCollapsed] = useState(Boolean(savedDraft.recentCollapsed))
  const [visibleRecentCount, setVisibleRecentCount] = useState(RECENT_PAGE_SIZE)
  const [recentDragHeight, setRecentDragHeight] = useState<number | null>(null)
  const [recentStripEl, setRecentStripEl] = useState<HTMLDivElement | null>(null)
  const [dragHovering, setDragHovering] = useState(false)
  const [draggingQuickItem, setDraggingQuickItem] = useState<QuickOutputItem | null>(null)
  const [quickDropHover, setQuickDropHover] = useState(false)
  const draggingQuickItemRef = useRef<QuickOutputItem | null>(null)
  const recentDrawerRef = useRef<HTMLDivElement | null>(null)
  const quickMentionRef = useRef<MentionPromptEditorHandle | null>(null)
  const isDesktop = isTauriRuntime()

  useEffect(() => {
    if (!recentStripEl) return
    const onWheel = (e: WheelEvent) => {
      if (recentStripEl.scrollWidth <= recentStripEl.clientWidth) return
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
      if (delta === 0) return
      e.preventDefault()
      recentStripEl.scrollLeft += delta
    }
    const onScroll = () => {
      const distToRight =
        recentStripEl.scrollWidth - recentStripEl.clientWidth - recentStripEl.scrollLeft
      if (distToRight < 180) {
        setVisibleRecentCount((cur) => (cur < history.length ? cur + RECENT_PAGE_SIZE : cur))
      }
    }
    recentStripEl.addEventListener('wheel', onWheel, { passive: false })
    recentStripEl.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      recentStripEl.removeEventListener('wheel', onWheel)
      recentStripEl.removeEventListener('scroll', onScroll)
    }
  }, [recentStripEl, history.length])

  useEffect(() => {
    if (!selectedId) return
    const idx = history.findIndex((x) => x.id === selectedId)
    if (idx >= visibleRecentCount) {
      setVisibleRecentCount(Math.ceil((idx + 1) / RECENT_PAGE_SIZE) * RECENT_PAGE_SIZE)
    }
  }, [selectedId, history, visibleRecentCount])

  const visibleRecentHistory = useMemo(
    () => history.slice(0, visibleRecentCount),
    [history, visibleRecentCount]
  )
  const remainingRecentCount = Math.max(0, history.length - visibleRecentHistory.length)

  const startRecentDrawerDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    if ((e.target as HTMLElement).closest('button')) return
    e.preventDefault()
    const startY = e.clientY
    const startH = recentCollapsed ? RECENT_DRAWER_COLLAPSED_H : RECENT_DRAWER_EXPANDED_H
    let moved = false
    let latestH = startH

    const onMove = (ev: PointerEvent) => {
      const dy = ev.clientY - startY
      if (!moved && Math.abs(dy) < 4) return
      moved = true
      latestH = Math.max(
        RECENT_DRAWER_COLLAPSED_H,
        Math.min(RECENT_DRAWER_EXPANDED_H, startH - dy)
      )
      setRecentDragHeight(latestH)
    }

    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      setRecentDragHeight(null)
      if (!moved) {
        setRecentCollapsed((v) => !v)
        return
      }
      const dy = ev.clientY - startY
      if (!recentCollapsed) {
        setRecentCollapsed(dy >= 24 || latestH < RECENT_DRAWER_MID_H)
      } else {
        setRecentCollapsed(!(dy <= -24 || latestH > RECENT_DRAWER_MID_H))
      }
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  // 视频参数（首尾帧与全能参考互斥切换，避免同时传参导致底层权重冲突或额外显存开销）
  const [vidPrompt, setVidPrompt] = useState(
    typeof savedDraft.vidPrompt === 'string' ? savedDraft.vidPrompt : ''
  )
  const [vidRatio, setVidRatio] = useState(
    savedDraft.vidRatio && QUICK_RATIO_VALUES.has(savedDraft.vidRatio) ? savedDraft.vidRatio : '16:9'
  )
  const [vidDuration, setVidDuration] = useState(
    typeof savedDraft.vidDuration === 'number' && Number.isFinite(savedDraft.vidDuration)
      ? Math.max(3, Math.min(MAX_SHOT_DURATION_SEC, Math.round(savedDraft.vidDuration)))
      : 5
  )
  const [vidPreset, setVidPreset] = useState<DirectorQualityPreset>(
    savedDraft.vidPreset ?? 'turbo_draft'
  )
  const [vidTurboEngine, setVidTurboEngine] = useState<
    'auto' | 'anyflow2' | 'pih3_4step' | 'pih3_2step' | 'fasth3'
  >(savedDraft.vidTurboEngine ?? 'auto')
  const [vidLatentUpscale, setVidLatentUpscale] = useState(Boolean(savedDraft.vidLatentUpscale))
  const [vidCodecOpsd, setVidCodecOpsd] = useState(Boolean(savedDraft.vidCodecOpsd))
  const [vidSeed, setVidSeed] = useState(
    typeof savedDraft.vidSeed === 'string' ? savedDraft.vidSeed : ''
  )
  const [vidAudio, setVidAudio] = useState<'generate' | 'mute'>(
    savedDraft.vidAudio === 'mute' ? 'mute' : 'generate'
  )
  const [vidRefMode, setVidRefMode] = useState<QuickVideoRefMode>(
    savedDraft.vidRefMode === 'keyframes' || savedDraft.vidRefMode === 'omni'
      ? savedDraft.vidRefMode
      : 'none'
  )
  const [firstFramePath, setFirstFramePath] = useState<string | null>(
    sanitizePersistedPath(savedDraft.firstFramePath)
  )
  const [lastFramePath, setLastFramePath] = useState<string | null>(
    sanitizePersistedPath(savedDraft.lastFramePath)
  )
  const [refPaths, setRefPaths] = useState<string[]>(
    sanitizePersistedPathList(savedDraft.refPaths, QUICK_OMNI_LIMITS.image)
  )
  const [refVideoPaths, setRefVideoPaths] = useState<string[]>(
    sanitizePersistedPathList(savedDraft.refVideoPaths, QUICK_OMNI_LIMITS.video)
  )
  const [refAudioPaths, setRefAudioPaths] = useState<string[]>(
    sanitizePersistedPathList(savedDraft.refAudioPaths, QUICK_OMNI_LIMITS.audio)
  )
  const [refLabels, setRefLabels] = useState<Record<string, string>>({})
  const [stagingRefs, setStagingRefs] = useState(false)
  const totalOmniRefs = refPaths.length + refVideoPaths.length + refAudioPaths.length

  // 图像参数
  const [imgMode, setImgMode] = useState<'generate' | 'edit'>(
    savedDraft.imgMode === 'edit' ? 'edit' : 'generate'
  )
  const [imgModel, setImgModel] = useState<'auto' | 'h3_image' | 'ideogram'>(
    savedDraft.imgModel === 'h3_image' || savedDraft.imgModel === 'ideogram'
      ? savedDraft.imgModel
      : 'auto'
  )
  const [imgPrompt, setImgPrompt] = useState(
    typeof savedDraft.imgPrompt === 'string' ? savedDraft.imgPrompt : ''
  )
  const [imgRatio, setImgRatio] = useState(
    savedDraft.imgRatio && QUICK_RATIO_VALUES.has(savedDraft.imgRatio) ? savedDraft.imgRatio : '16:9'
  )
  const [imgMp, setImgMp] = useState(
    typeof savedDraft.imgMp === 'number' && Number.isFinite(savedDraft.imgMp) ? savedDraft.imgMp : 1.0
  )
  const [imgSrcPath, setImgSrcPath] = useState<string | null>(
    sanitizePersistedPath(savedDraft.imgSrcPath)
  )
  const [imgRefPaths, setImgRefPaths] = useState<string[]>(
    sanitizePersistedPathList(savedDraft.imgRefPaths, 4)
  )
  const [imgSnapback, setImgSnapback] = useState(
    typeof savedDraft.imgSnapback === 'boolean' ? savedDraft.imgSnapback : true
  )
  const [imgSecondPass, setImgSecondPass] = useState(Boolean(savedDraft.imgSecondPass))
  const [imgSecondPassScale, setImgSecondPassScale] = useState<number>(
    typeof savedDraft.imgSecondPassScale === 'number' &&
      [1, 1.5, 2].includes(savedDraft.imgSecondPassScale)
      ? savedDraft.imgSecondPassScale
      : 1.5
  )
  const [imgSecondPassDenoise, setImgSecondPassDenoise] = useState<number>(
    typeof savedDraft.imgSecondPassDenoise === 'number' &&
      Number.isFinite(savedDraft.imgSecondPassDenoise)
      ? Math.max(0.15, Math.min(0.75, savedDraft.imgSecondPassDenoise))
      : 0.38
  )
  const [imgSecondPassSteps, setImgSecondPassSteps] = useState<number>(
    typeof savedDraft.imgSecondPassSteps === 'number' &&
      [0, 4, 6, 8, 12].includes(savedDraft.imgSecondPassSteps)
      ? savedDraft.imgSecondPassSteps
      : 0
  )
  const [imgSeed, setImgSeed] = useState(
    typeof savedDraft.imgSeed === 'string' ? savedDraft.imgSeed : ''
  )
  const selectedImage = kitFiles && imageChoice(kitFiles, imgModel, imgMode === 'edit')
  const effectiveImgIsIdeogram = selectedImage === 'ideogram'
  const effectiveImgIsH3Image = selectedImage === 'h3_image'
  useEffect(() => {
    if (kitFiles && imgModel !== 'auto' && imgModel !== selectedImage) setImgModel('auto')
  }, [kitFiles, imgModel, selectedImage])

  // 超清参数（支持切换「图片超清 / 视频超清」并保留各自已选素材与细粒度参数）
  const [upMediaMode, setUpMediaMode] = useState<'image' | 'video'>(initialUpMode)
  const [upImageSourcePath, setUpImageSourcePath] = useState<string | null>(
    sanitizePersistedPath(savedDraft.upImageSourcePath)
  )
  const [upVideoSourcePath, setUpVideoSourcePath] = useState<string | null>(
    sanitizePersistedPath(savedDraft.upVideoSourcePath)
  )
  const upSourcePath = upMediaMode === 'image' ? upImageSourcePath : upVideoSourcePath
  const setUpSourcePath = (next: string | null) => {
    if (!next) {
      if (upMediaMode === 'image') setUpImageSourcePath(null)
      else setUpVideoSourcePath(null)
      return
    }
    if (isImagePath(next)) {
      setUpMediaMode('image')
      setUpImageSourcePath(next)
    } else {
      setUpMediaMode('video')
      setUpVideoSourcePath(next)
    }
  }
  const [upscaler, setUpscaler] = useState<
    'relayvsr' | 'relayvsr-x4' | 'seedvr2' | 'seedvr2-7b' | 'taomate_refvsr'
  >(savedDraft.upscaler ?? 'relayvsr')
  // SeedVR2 参数
  const [upScale, setUpScale] = useState<number>(
    typeof savedDraft.upScale === 'number' && [1.5, 2, 3, 4].includes(savedDraft.upScale)
      ? savedDraft.upScale
      : 2
  )
  const [upColorFix, setUpColorFix] = useState<'lab' | 'wavelet' | 'adain' | 'off'>(
    savedDraft.upColorFix === 'wavelet' ||
      savedDraft.upColorFix === 'adain' ||
      savedDraft.upColorFix === 'off'
      ? savedDraft.upColorFix
      : 'lab'
  )
  const [upNoise, setUpNoise] = useState<number>(
    typeof savedDraft.upNoise === 'number' && Number.isFinite(savedDraft.upNoise)
      ? Math.max(0, Math.min(0.3, savedDraft.upNoise))
      : 0
  )
  const [upTile, setUpTile] = useState<number>(
    typeof savedDraft.upTile === 'number' && [0, 512, 768, 1024].includes(savedDraft.upTile)
      ? savedDraft.upTile
      : 0
  )
  const [upTileOverlap, setUpTileOverlap] = useState<number>(
    typeof savedDraft.upTileOverlap === 'number' && [32, 64, 96].includes(savedDraft.upTileOverlap)
      ? savedDraft.upTileOverlap
      : 64
  )
  const [upBatch, setUpBatch] = useState<number>(
    typeof savedDraft.upBatch === 'number' && [0, 5, 9, 13, 17].includes(savedDraft.upBatch)
      ? savedDraft.upBatch
      : 0
  )
  const [upOverlap, setUpOverlap] = useState<number>(
    typeof savedDraft.upOverlap === 'number' && [0, 1, 2].includes(savedDraft.upOverlap)
      ? savedDraft.upOverlap
      : 0
  )
  // RelayVSR 参数
  const [upDetail, setUpDetail] = useState<number>(
    typeof savedDraft.upDetail === 'number' && Number.isFinite(savedDraft.upDetail)
      ? Math.max(0, Math.min(1, savedDraft.upDetail))
      : 0.5
  )
  const [upInterval, setUpInterval] = useState<number>(
    typeof savedDraft.upInterval === 'number' && [0, 4, 8, 16].includes(savedDraft.upInterval)
      ? savedDraft.upInterval
      : 0
  )
  // TaoMate-RefVSR 参数（仅视频）
  const [upPrompt, setUpPrompt] = useState(
    typeof savedDraft.upPrompt === 'string' ? savedDraft.upPrompt : ''
  )
  const [upDenoise, setUpDenoise] = useState(
    typeof savedDraft.upDenoise === 'number' && Number.isFinite(savedDraft.upDenoise)
      ? Math.max(0.2, Math.min(0.8, savedDraft.upDenoise))
      : 0.5
  )
  const [upSteps, setUpSteps] = useState<1 | 2>(savedDraft.upSteps === 1 ? 1 : 2)
  // 通用种子
  const [upSeed, setUpSeed] = useState(
    typeof savedDraft.upSeed === 'string' ? savedDraft.upSeed : ''
  )
  const upSourceIsImage = upMediaMode === 'image'
  const isSeedvr2Selected = upscaler === 'seedvr2' || upscaler === 'seedvr2-7b'
  const isRelayvsrSelected = upscaler === 'relayvsr' || upscaler === 'relayvsr-x4'

  // 同步当前子标签页至 URL 查询串（/quick?tab=upscale&mode=image），刷新后停留在精确子页
  useEffect(() => {
    syncStudioUrl(
      {
        viewMode: 'home',
        homeSection: 'quick',
        quickTab: tab,
        upscaleMode: tab === 'upscale' ? upMediaMode : undefined
      },
      'replace'
    )
  }, [tab, upMediaMode])

  // 防抖持久化快速创作草稿与参数（纯文本/标量/路径引用，严格零 base64）
  useEffect(() => {
    const timer = setTimeout(() => {
      const payload: QuickDraftStorage = {
        tab,
        selectedId,
        recentCollapsed,
        vidPrompt,
        vidRatio,
        vidDuration,
        vidPreset,
        vidTurboEngine,
        vidLatentUpscale,
        vidCodecOpsd,
        vidSeed,
        vidAudio,
        vidRefMode,
        firstFramePath,
        lastFramePath,
        refPaths,
        refVideoPaths,
        refAudioPaths,
        imgMode,
        imgModel,
        imgPrompt,
        imgRatio,
        imgMp,
        imgSrcPath,
        imgRefPaths,
        imgSnapback,
        imgSecondPass,
        imgSecondPassScale,
        imgSecondPassDenoise,
        imgSecondPassSteps,
        imgSeed,
        upMediaMode,
        upImageSourcePath,
        upVideoSourcePath,
        upscaler,
        upScale,
        upColorFix,
        upNoise,
        upTile,
        upTileOverlap,
        upBatch,
        upOverlap,
        upDetail,
        upInterval,
        upPrompt,
        upDenoise,
        upSteps,
        upSeed
      }
      writeLocalJson(QUICK_DRAFT_STORAGE_KEY, payload)
    }, 220)
    return () => clearTimeout(timer)
  }, [
    tab,
    selectedId,
    recentCollapsed,
    vidPrompt,
    vidRatio,
    vidDuration,
    vidPreset,
    vidTurboEngine,
    vidLatentUpscale,
    vidCodecOpsd,
    vidSeed,
    vidAudio,
    vidRefMode,
    firstFramePath,
    lastFramePath,
    refPaths,
    refVideoPaths,
    refAudioPaths,
    imgMode,
    imgModel,
    imgPrompt,
    imgRatio,
    imgMp,
    imgSrcPath,
    imgRefPaths,
    imgSnapback,
    imgSecondPass,
    imgSecondPassScale,
    imgSecondPassDenoise,
    imgSecondPassSteps,
    imgSeed,
    upMediaMode,
    upImageSourcePath,
    upVideoSourcePath,
    upscaler,
    upScale,
    upColorFix,
    upNoise,
    upTile,
    upTileOverlap,
    upBatch,
    upOverlap,
    upDetail,
    upInterval,
    upPrompt,
    upDenoise,
    upSteps,
    upSeed
  ])

  useEffect(() => {
    if (
      vidDuration > AUTO_WINDOW_THRESHOLD_SEC &&
      (vidTurboEngine === 'pih3_4step' || vidTurboEngine === 'pih3_2step')
    ) {
      setVidTurboEngine('auto')
    } else if (vidRefMode === 'keyframes' && vidTurboEngine === 'fasth3') {
      setVidTurboEngine('auto')
    }
  }, [vidDuration, vidRefMode, vidTurboEngine])

  useEffect(() => {
    if (!doctor) return
    const readyMap: Record<typeof upscaler, boolean> = {
      relayvsr: hasRelayvsr,
      'relayvsr-x4': hasRelayvsrX4,
      seedvr2: hasSeedvr23b,
      'seedvr2-7b': hasSeedvr27b,
      taomate_refvsr: hasTaomateRefvsr && !upSourceIsImage
    }
    if (!readyMap[upscaler]) {
      const firstReady = (
        ['relayvsr', 'relayvsr-x4', 'seedvr2', 'seedvr2-7b', 'taomate_refvsr'] as const
      ).find((k) => readyMap[k])
      if (firstReady) setUpscaler(firstReady)
    }
  }, [doctor, hasRelayvsr, hasRelayvsrX4, hasSeedvr23b, hasSeedvr27b, hasTaomateRefvsr, upSourceIsImage, upscaler])

  const loadHistory = async () => {
    try {
      const items = await telaApi.listQuickOutputs()
      setHistory(items)
      if (!selectedId && items.length > 0) setSelectedId(items[0].id)
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    void loadHistory()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyRevision])

  useEffect(() => {
    if (!quickPrefill) return
    setTab(quickPrefill.tab)
    if (quickPrefill.tab === 'video') {
      if (quickPrefill.prompt !== undefined) setVidPrompt(quickPrefill.prompt)
      if (quickPrefill.aspectRatio && QUICK_RATIO_VALUES.has(quickPrefill.aspectRatio)) {
        setVidRatio(quickPrefill.aspectRatio)
      }
      if (quickPrefill.durationSec) {
        setVidDuration(
          Math.max(3, Math.min(MAX_SHOT_DURATION_SEC, Math.round(quickPrefill.durationSec)))
        )
      }
      if (quickPrefill.preset) setVidPreset(quickPrefill.preset)
      if (quickPrefill.turboEngine) setVidTurboEngine(quickPrefill.turboEngine)
      if (quickPrefill.latentUpscale !== undefined) setVidLatentUpscale(quickPrefill.latentUpscale)
      if (quickPrefill.codecOpsd !== undefined) setVidCodecOpsd(quickPrefill.codecOpsd)
      setVidSeed(quickPrefill.seed ? String(quickPrefill.seed) : '')
      if (quickPrefill.audioMode) setVidAudio(quickPrefill.audioMode)
      if (quickPrefill.refMode) setVidRefMode(quickPrefill.refMode)
      if (quickPrefill.firstFramePath !== undefined) setFirstFramePath(quickPrefill.firstFramePath)
      if (quickPrefill.lastFramePath !== undefined) setLastFramePath(quickPrefill.lastFramePath)
      if (quickPrefill.refImagePaths !== undefined) setRefPaths(quickPrefill.refImagePaths)
      if (quickPrefill.refVideoPaths !== undefined) setRefVideoPaths(quickPrefill.refVideoPaths)
      if (quickPrefill.refAudioPaths !== undefined) setRefAudioPaths(quickPrefill.refAudioPaths)
    } else if (quickPrefill.tab === 'image') {
      if (quickPrefill.imageMode) setImgMode(quickPrefill.imageMode)
      if (quickPrefill.imageModel) setImgModel(quickPrefill.imageModel)
      if (quickPrefill.prompt !== undefined) setImgPrompt(quickPrefill.prompt)
      if (quickPrefill.aspectRatio && QUICK_RATIO_VALUES.has(quickPrefill.aspectRatio)) {
        setImgRatio(quickPrefill.aspectRatio)
      }
      if (quickPrefill.megapixels) setImgMp(quickPrefill.megapixels)
      if (quickPrefill.sourceImagePath !== undefined) setImgSrcPath(quickPrefill.sourceImagePath)
      if (quickPrefill.refImagePaths !== undefined) setImgRefPaths(quickPrefill.refImagePaths)
      if (typeof quickPrefill.snapback === 'boolean') setImgSnapback(quickPrefill.snapback)
      if (typeof quickPrefill.secondPass === 'boolean') setImgSecondPass(quickPrefill.secondPass)
      if (
        typeof quickPrefill.secondPassScale === 'number' &&
        [1, 1.5, 2].includes(quickPrefill.secondPassScale)
      ) {
        setImgSecondPassScale(quickPrefill.secondPassScale)
      }
      if (typeof quickPrefill.secondPassDenoise === 'number') {
        setImgSecondPassDenoise(Math.max(0.15, Math.min(0.75, quickPrefill.secondPassDenoise)))
      }
      if (
        typeof quickPrefill.secondPassSteps === 'number' &&
        [4, 6, 8, 12].includes(quickPrefill.secondPassSteps)
      ) {
        setImgSecondPassSteps(quickPrefill.secondPassSteps)
      } else if (quickPrefill.secondPassSteps === null) {
        setImgSecondPassSteps(0)
      }
      setImgSeed(quickPrefill.seed ? String(quickPrefill.seed) : '')
    } else if (quickPrefill.tab === 'upscale') {
      if (quickPrefill.upscaleSourcePath !== undefined) {
        setUpSourcePath(quickPrefill.upscaleSourcePath)
      }
      if (quickPrefill.upscaler) setUpscaler(quickPrefill.upscaler)
      if (quickPrefill.upscalePrompt !== undefined) setUpPrompt(quickPrefill.upscalePrompt || '')
      if (typeof quickPrefill.upscaleDenoise === 'number') setUpDenoise(quickPrefill.upscaleDenoise)
    }
    clearQuickPrefill()
    pushToast('info', '已从生成历史载入参数')
  }, [quickPrefill, clearQuickPrefill, pushToast])

  const stagePickedMedia = async (rawPath: string): Promise<string> => {
    try {
      const staged = await telaApi.stageQuickInput(rawPath)
      const originalName = rawPath.split(/[\\/]/).pop()
      if (originalName && staged !== rawPath) {
        setRefLabels((prev) => (prev[staged] ? prev : { ...prev, [staged]: originalName }))
      }
      return staged
    } catch {
      return rawPath
    }
  }

  const previewUrlForPath = (p: string | null): string => {
    if (!p) return ''
    const norm = p.trim().replace(/\\/g, '/')
    if (norm.startsWith('outputs/') || norm.startsWith('projects/')) {
      return buildMediaUrl(norm)
    }
    return ''
  }

  const selectedItem = history.find((x) => x.id === selectedId) || history[0] || null
  const selectedIsImage = Boolean(
    selectedItem && (selectedItem.kind === 'image' || isImagePath(selectedItem.relPath))
  )
  const liveJob = liveJobs['quick_lab']
  const activeLiveJob =
    liveJob &&
    (liveJob.status === 'queued' || liveJob.status === 'in_progress' || liveJob.status === 'saving')
      ? liveJob
      : null
  const isLiveRunning = busy || Boolean(activeLiveJob)

  type UpscalerChoice = 'relayvsr' | 'relayvsr-x4' | 'seedvr2' | 'seedvr2-7b' | 'taomate_refvsr'
  const upscalerReadyMap: Record<UpscalerChoice, boolean> = {
    relayvsr: hasRelayvsr,
    'relayvsr-x4': hasRelayvsrX4,
    seedvr2: hasSeedvr23b,
    'seedvr2-7b': hasSeedvr27b,
    taomate_refvsr: hasTaomateRefvsr
  }

  const resolveReadyUpscaler = (
    preferred: UpscalerChoice,
    targetIsImage = false
  ): UpscalerChoice | null => {
    const allowed: UpscalerChoice[] = targetIsImage
      ? ['relayvsr', 'relayvsr-x4', 'seedvr2', 'seedvr2-7b']
      : ['relayvsr', 'relayvsr-x4', 'seedvr2', 'seedvr2-7b', 'taomate_refvsr']
    if (doctor) {
      if (allowed.includes(preferred) && upscalerReadyMap[preferred]) return preferred
      return allowed.find((k) => upscalerReadyMap[k]) ?? null
    }
    return allowed.includes(preferred) ? preferred : 'relayvsr'
  }

  useEffect(() => {
    if (!selectedItem?.sourceRelPath && compareOn) {
      setCompareOn(false)
    }
  }, [selectedItem, compareOn])

  const ensureReady = () => {
    if (doctor && !doctor.inventory.videoReady) {
      pushToast('error', '视频模型尚未齐全，请在「模型中心」查看核心视频方案')
      setHomeSection('models')
      return false
    }
    return true
  }

  const handleRunVideo = async () => {
    if (!ensureReady()) return
    if (!vidPrompt.trim()) {
      pushToast('error', '请先输入画面描述')
      return
    }
    if (vidPreset === 'master_vsr' && doctor && !hasRelayvsr) {
      pushToast('error', '「2x 超清母带」需先安装 RelayVSR 2x 超分包，请前往「模型中心」安装或切换其他档位')
      setHomeSection('models')
      return
    }
    if (vidRefMode === 'keyframes' && !firstFramePath && !lastFramePath) {
      pushToast('error', '首尾帧模式请至少上传首帧图或尾帧图，或切换为「文生视频」')
      return
    }
    if (vidRefMode === 'omni' && totalOmniRefs === 0) {
      pushToast('error', '全能参考模式请至少添加 1 个参考素材（图片、视频或音频），或切换为「文生视频」')
      return
    }
    clearJobError('quick_lab')
    setBusy(true)
    try {
      const item = await telaApi.quickRunVideo({
        prompt: vidPrompt.trim(),
        aspectRatio: vidRatio,
        durationSec: vidDuration,
        preset: vidPreset,
        audioMode: vidAudio,
        refMode: vidRefMode,
        firstFramePath: vidRefMode === 'keyframes' ? firstFramePath : null,
        lastFramePath: vidRefMode === 'keyframes' ? lastFramePath : null,
        refImagePaths: vidRefMode === 'omni' ? refPaths : [],
        refVideoPaths: vidRefMode === 'omni' ? refVideoPaths : [],
        refAudioPaths: vidRefMode === 'omni' ? refAudioPaths : [],
        turboEngine: vidPreset === 'turbo_draft' ? vidTurboEngine : 'auto',
        latentUpscale: hasLatentUpscaler3d && vidPreset !== 'master_vsr' ? vidLatentUpscale : false,
        codecOpsd:
          hasCodecopsd &&
          vidRefMode === 'omni' &&
          refVideoPaths.length > 0 &&
          vidDuration <= AUTO_WINDOW_THRESHOLD_SEC
            ? vidCodecOpsd
            : false,
        seed: parseOptionalSeed(vidSeed)
      })
      setHistory((prev) => [item, ...prev.filter((x) => x.id !== item.id)])
      setSelectedId(item.id)
      setCompareOn(false)
      await refreshEngineStatus()
      pushToast('success', '视频创作完成')
    } catch (err) {
      const msg = String(err)
      if (!msg.includes('已取消')) pushToast('error', msg)
    } finally {
      setBusy(false)
    }
  }

  const handleRunImage = async () => {
    const imageReady = Boolean(!doctor || doctor.inventory.videoReady || hasH3Image || hasIdeogram)
    if (!imageReady) {
      pushToast('error', '请先在「模型中心」安装生图或核心模型权重')
      setHomeSection('models')
      return
    }
    if (!imgPrompt.trim()) {
      pushToast('error', '请先输入画面描述')
      return
    }
    if (imgMode === 'edit' && !imgSrcPath) {
      pushToast('error', '请先选择需要修改的原图')
      return
    }
    clearJobError('quick_lab')
    setBusy(true)
    try {
      const item = await telaApi.quickRunImage({
        mode: imgMode,
        prompt: imgPrompt.trim(),
        aspectRatio: imgRatio,
        megapixels: effectiveImgIsH3Image ? imgMp : Math.min(4.0, imgMp),
        model: selectedImage ?? doctor?.inventory.defaultRef2va ?? doctor?.inventory.defaultFl2va ?? null,
        sourceImagePath: imgMode === 'edit' ? imgSrcPath : null,
        refImagePaths: effectiveImgIsIdeogram || imgMode === 'edit' ? imgRefPaths : [],
        snapback: imgMode === 'edit' && effectiveImgIsIdeogram ? imgSnapback : null,
        secondPass: imgSecondPass,
        secondPassScale: imgSecondPass ? imgSecondPassScale : undefined,
        secondPassDenoise: imgSecondPass ? imgSecondPassDenoise : undefined,
        secondPassSteps: imgSecondPass && imgSecondPassSteps > 0 ? imgSecondPassSteps : null,
        seed: parseOptionalSeed(imgSeed)
      })
      setHistory((prev) => [item, ...prev.filter((x) => x.id !== item.id)])
      setSelectedId(item.id)
      setCompareOn(Boolean(item.sourceRelPath))
      await refreshEngineStatus()
      pushToast(
        'success',
        imgMode === 'edit'
          ? '图片编辑完成'
          : imgSecondPass
            ? '图片二次采样细化完成'
            : '图片生成完成'
      )
    } catch (err) {
      const msg = String(err)
      if (!msg.includes('已取消')) pushToast('error', msg)
    } finally {
      setBusy(false)
    }
  }

  /** 对当前预览图片执行一键二次采样细化（ComfyUI Hires-Fix 式二轮采样精修，完成后自动开启 A/B 对比） */
  const handleRunImageRefine = async (
    targetItem: QuickOutputItem,
    scale: number,
    denoise: number
  ) => {
    const imageReady = Boolean(!doctor || doctor.inventory.videoReady || hasH3Image || hasIdeogram)
    if (!imageReady) {
      pushToast('error', '请先在「模型中心」安装生图或核心模型权重')
      setHomeSection('models')
      return
    }
    const lowModel = (targetItem.model || '').toLowerCase()
    const inferredModel = lowModel.includes('ideogram')
      ? hasIdeogram
        ? 'ideogram'
        : null
      : lowModel.includes('h3_image') || lowModel.includes('h3-image')
        ? hasH3Image
          ? 'h3_image'
          : null
        : imgModel === 'auto'
          ? null
          : imgModel

    clearJobError('quick_lab')
    setBusy(true)
    try {
      const item = await telaApi.quickRunImage({
        mode: 'refine',
        prompt: targetItem.prompt || imgPrompt.trim(),
        aspectRatio: imgRatio,
        megapixels: 1.0,
        model: inferredModel,
        sourceImagePath: targetItem.relPath,
        secondPass: true,
        secondPassScale: scale,
        secondPassDenoise: denoise,
        secondPassSteps: imgSecondPassSteps > 0 ? imgSecondPassSteps : null,
        seed: parseOptionalSeed(imgSeed)
      })
      setHistory((prev) => [item, ...prev.filter((x) => x.id !== item.id)])
      setSelectedId(item.id)
      setCompareOn(Boolean(item.sourceRelPath))
      await refreshEngineStatus()
      pushToast('success', `${scale === 1 ? '原尺寸' : `${scale}x `}二次采样细化完成`)
    } catch (err) {
      const msg = String(err)
      if (!msg.includes('已取消')) pushToast('error', msg)
    } finally {
      setBusy(false)
    }
  }

  const handleRunUpscale = async (
    targetPath?: string,
    allowFallback = false,
    explicitUpscaler?: UpscalerChoice
  ) => {
    const src = targetPath || upSourcePath
    if (!src) {
      pushToast('error', '请先选择需要超清放大的视频或图片文件')
      return
    }
    const targetIsImage = isImagePath(src)
    let chosen: UpscalerChoice = explicitUpscaler ?? upscaler
    if (explicitUpscaler) {
      setUpscaler(explicitUpscaler)
    }
    if (targetIsImage && chosen === 'taomate_refvsr') {
      if (explicitUpscaler) {
        pushToast('info', 'TaoMate-RefVSR 仅支持视频，图片超清请选择 RelayVSR 或 SeedVR2')
        return
      }
      const fb = resolveReadyUpscaler('relayvsr', true)
      if (!fb) {
        pushToast('error', '图片超清放大需安装 RelayVSR 或 SeedVR2 超分包')
        setHomeSection('models')
        return
      }
      chosen = fb
    }
    if (doctor) {
      const selectedReady = upscalerReadyMap[chosen]
      if (!selectedReady) {
        if (allowFallback) {
          const fallback = resolveReadyUpscaler(chosen, targetIsImage)
          if (!fallback) {
            pushToast('error', '尚未安装超清放大模型，请先前往「模型中心 → 高清放大」按需下载')
            setHomeSection('models')
            return
          }
          chosen = fallback
        } else {
          const fallback = resolveReadyUpscaler(chosen, targetIsImage)
          pushToast(
            'error',
            fallback
              ? '当前所选超分引擎尚未安装，请前往「模型中心 → 高清放大」下载或切换为已就绪引擎'
              : '尚未安装超清放大模型，请前往「模型中心 → 高清放大」按需下载'
          )
          if (!fallback) setHomeSection('models')
          return
        }
      }
    }
    clearJobError('quick_lab')
    setBusy(true)
    try {
      const seedVal = parseOptionalSeed(upSeed)
      const upscaleOpts: QuickUpscaleOptions = {}
      if (chosen === 'taomate_refvsr') {
        upscaleOpts.prompt = upPrompt.trim() || null
        upscaleOpts.denoise = upDenoise
        upscaleOpts.steps = upSteps
        if (seedVal) upscaleOpts.seed = seedVal
      } else if (chosen === 'seedvr2' || chosen === 'seedvr2-7b') {
        // 顶部快捷下拉默认用当前面板配置（若用户未切入该引擎也保持合理默认 2x + lab）
        upscaleOpts.scale = explicitUpscaler && !isSeedvr2Selected ? 2 : upScale
        upscaleOpts.colorFix = upColorFix
        if (upNoise > 0.001) upscaleOpts.noise = upNoise
        if (upTile > 0) {
          upscaleOpts.tile = upTile
          upscaleOpts.tileOverlap = upTileOverlap
        }
        if (!targetIsImage) {
          if (upBatch > 0) upscaleOpts.batch = upBatch
          if (upOverlap > 0) upscaleOpts.overlap = upOverlap
        }
        if (seedVal) upscaleOpts.seed = seedVal
      } else {
        upscaleOpts.detail = upDetail
        if (!targetIsImage && upInterval > 0) upscaleOpts.interval = upInterval
        if (seedVal) upscaleOpts.seed = seedVal
      }

      const item = await telaApi.quickUpscaleVideo(src, chosen, upscaleOpts)
      setHistory((prev) => [item, ...prev.filter((x) => x.id !== item.id)])
      setSelectedId(item.id)
      setCompareOn(true)
      await refreshEngineStatus()
      const doneScale =
        chosen === 'taomate_refvsr'
          ? 'RefVSR 引导超清'
          : chosen === 'relayvsr-x4'
            ? '4x 超清放大'
            : chosen === 'seedvr2' || chosen === 'seedvr2-7b'
              ? `${upscaleOpts.scale ?? 2}x 超清放大`
              : '2x 超清放大'
      pushToast('success', `${doneScale}完成`)
    } catch (err) {
      const msg = String(err)
      if (!msg.includes('已取消')) pushToast('error', msg)
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async (id: string) => {
    try {
      await telaApi.deleteQuickOutput(id)
      setHistory((prev) => {
        const next = prev.filter((x) => x.id !== id)
        if (selectedId === id) setSelectedId(next[0]?.id ?? null)
        return next
      })
      pushToast('info', '已删除记录与本地文件')
    } catch (err) {
      pushToast('error', String(err))
    }
  }

  const shortName = (p: string | null) => {
    if (!p) return ''
    return p.split(/[\\/]/).pop() || p
  }

  const labelForRef = (p: string) => refLabels[p] || shortName(p)

  const thumbUrlForPath = (p: string | null, maxW = 320): string => {
    if (!p) return ''
    const norm = p.trim().replace(/\\/g, '/')
    if (norm.startsWith('outputs/') || norm.startsWith('projects/')) {
      return buildThumbUrl(norm, null, maxW)
    }
    return ''
  }

  const omniImageItems = useMemo<SharedRefAssetItem[]>(
    () =>
      refPaths.map((rp, idx) => ({
        id: `img:${idx}`,
        kind: 'image',
        slotIndex: idx,
        displayNumber: idx + 1,
        alias: labelForRef(rp) || `图${idx + 1}`,
        mediaUrl: previewUrlForPath(rp),
        thumbUrl: thumbUrlForPath(rp, 320),
        downloadName: labelForRef(rp) || undefined,
        mentionTag: officialTagForAsset('image', idx + 1)
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [refPaths, refLabels]
  )

  const omniVideoItems = useMemo<SharedRefAssetItem[]>(
    () =>
      refVideoPaths.map((rp, idx) => ({
        id: `vid:${idx}`,
        kind: 'video',
        slotIndex: idx,
        displayNumber: idx + 1,
        alias: labelForRef(rp) || `视${idx + 1}`,
        mediaUrl: previewUrlForPath(rp),
        thumbUrl: thumbUrlForPath(rp, 320),
        downloadName: labelForRef(rp) || undefined,
        mentionTag: officialTagForAsset('video', idx + 1)
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [refVideoPaths, refLabels]
  )

  const omniAudioItems = useMemo<SharedRefAssetItem[]>(
    () =>
      refAudioPaths.map((rp, idx) => ({
        id: `aud:${idx}`,
        kind: 'audio',
        slotIndex: idx,
        displayNumber: idx + 1,
        alias: labelForRef(rp) || `音${idx + 1}`,
        mediaUrl: previewUrlForPath(rp),
        downloadName: labelForRef(rp) || undefined,
        mentionTag: officialTagForAsset('audio', idx + 1)
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [refAudioPaths, refLabels]
  )

  /** 快捷创作「全能参考」@ 引用目录（与导演台对齐：<Picture N> / <Video N> / <Audio N>） */
  const quickMentionItems = useMemo<SharedMentionItem[]>(() => {
    const out: SharedMentionItem[] = []
    omniImageItems.forEach((it, idx) => {
      const rp = refPaths[idx]
      out.push({
        id: it.id,
        kind: 'image',
        slotIndex: idx,
        slotNumber: it.displayNumber,
        activeNumber: it.displayNumber,
        tag: it.mentionTag,
        alias: it.alias,
        displayLabel: `图${it.displayNumber}·${it.alias}`,
        pickerLabel: `图${it.displayNumber} · ${it.alias}`,
        scope: 'shot',
        thumbUrl: it.thumbUrl || it.mediaUrl,
        mediaUrl: it.mediaUrl,
        relPath: rp,
        fileName: it.downloadName
      })
    })
    omniVideoItems.forEach((it, idx) => {
      const rp = refVideoPaths[idx]
      out.push({
        id: it.id,
        kind: 'video',
        slotIndex: idx,
        slotNumber: it.displayNumber,
        activeNumber: it.displayNumber,
        tag: it.mentionTag,
        alias: it.alias,
        displayLabel: `视${it.displayNumber}·${it.alias}`,
        pickerLabel: `视${it.displayNumber} · ${it.alias}`,
        scope: 'shot',
        thumbUrl: it.thumbUrl || '',
        mediaUrl: it.mediaUrl,
        relPath: rp,
        fileName: it.downloadName
      })
    })
    omniAudioItems.forEach((it, idx) => {
      const rp = refAudioPaths[idx]
      out.push({
        id: it.id,
        kind: 'audio',
        slotIndex: idx,
        slotNumber: it.displayNumber,
        activeNumber: it.displayNumber,
        tag: it.mentionTag,
        alias: it.alias,
        displayLabel: `音${it.displayNumber}·${it.alias}`,
        pickerLabel: `音${it.displayNumber} · ${it.alias}`,
        scope: 'shot',
        thumbUrl: '',
        mediaUrl: it.mediaUrl,
        relPath: rp,
        fileName: it.downloadName
      })
    })
    return out
  }, [omniImageItems, omniVideoItems, omniAudioItems, refPaths, refVideoPaths, refAudioPaths])

  const handleAddOmniRef = async (kind: DirectorAssetKind) => {
    const limit = QUICK_OMNI_LIMITS[kind]
    const current =
      kind === 'image' ? refPaths : kind === 'video' ? refVideoPaths : refAudioPaths
    const remaining = limit - current.length
    const kindLabel = kind === 'image' ? '图片' : kind === 'video' ? '视频' : '音频'
    if (remaining <= 0) {
      pushToast('info', `参考${kindLabel}已达模型上限（${limit} 个）`)
      return
    }
    const files = await telaApi.pickMediaFiles(kind, true)
    if (!files.length) return
    setStagingRefs(true)
    try {
      const picked = files.slice(0, remaining)
      const staged = await Promise.all(picked.map(stagePickedMedia))
      const appendUnique = (prev: string[]) => {
        const seen = new Set(prev)
        const next = [...prev]
        for (const p of staged) {
          if (!seen.has(p) && next.length < limit) {
            seen.add(p)
            next.push(p)
          }
        }
        return next
      }
      if (kind === 'image') setRefPaths(appendUnique)
      else if (kind === 'video') setRefVideoPaths(appendUnique)
      else setRefAudioPaths(appendUnique)

      if (files.length > remaining) {
        pushToast('info', `参考${kindLabel}上限 ${limit} 个，已自动截取前 ${remaining} 个`)
      }
    } finally {
      setStagingRefs(false)
    }
  }

  const handleRemoveOmniRef = (kind: DirectorAssetKind, assetId: string) => {
    const idx = Number(assetId.split(':')[1])
    if (!Number.isInteger(idx) || idx < 0) return
    if (kind === 'image') setRefPaths((prev) => prev.filter((_, i) => i !== idx))
    else if (kind === 'video') setRefVideoPaths((prev) => prev.filter((_, i) => i !== idx))
    else setRefAudioPaths((prev) => prev.filter((_, i) => i !== idx))
  }

  const handleInsertOmniMention = (tag: string) => {
    if (quickMentionRef.current) {
      quickMentionRef.current.insertTag(tag)
      return
    }
    setVidPrompt((prev) => (prev.trim() ? `${prev.trim()} ${tag}` : `${tag} `))
  }

  const handleClearAllOmniRefs = () => {
    setRefPaths([])
    setRefVideoPaths([])
    setRefAudioPaths([])
  }

  /** 打开「最近快速创作」条目的完整生成参数详情弹窗（先用当前数据秒开，再异步补全后端账本详细参数） */
  const openQuickItemDetail = async (item: QuickOutputItem) => {
    setSelectedId(item.id)
    const fallback = quickItemToFallbackRecord(item)
    setDetailRecord(fallback)
    try {
      const page = await telaApi.listGenerationHistory({ limit: 200, offset: 0 })
      const matched = page.items.find(
        (r) => r.quickItemId === item.id || r.outputRelPath === item.relPath
      )
      if (matched) {
        setDetailRecord((cur) => (cur?.id === fallback.id ? matched : cur))
      }
    } catch {
      // 保留兜底记录展示
    }
  }

  const openHistoryPicker = (
    target: 'firstFrame' | 'lastFrame' | 'omni' | 'imgSrc' | 'imgRefs' | 'upscale',
    preferredKind?: DirectorAssetKind
  ) => {
    if (target === 'firstFrame' || target === 'lastFrame') {
      setHistoryPicker({
        target,
        allowedTypes: ['image'],
        defaultType: 'image',
        multiple: false,
        maxSelect: 1,
        title: target === 'firstFrame' ? '从历史素材选择首帧图' : '从历史素材选择尾帧图'
      })
      return
    }
    if (target === 'omni') {
      setHistoryPicker({
        target,
        allowedTypes: ['image', 'video', 'audio'],
        defaultType: preferredKind ?? 'all',
        multiple: true,
        maxSelect: 16,
        title: '从历史素材选择参考文件'
      })
      return
    }
    if (target === 'imgSrc') {
      setHistoryPicker({
        target,
        allowedTypes: ['image'],
        defaultType: 'image',
        multiple: false,
        maxSelect: 1,
        title: '从历史素材选择编辑原图'
      })
      return
    }
    if (target === 'imgRefs') {
      const rem = Math.max(1, 4 - imgRefPaths.length)
      setHistoryPicker({
        target,
        allowedTypes: ['image'],
        defaultType: 'image',
        multiple: true,
        maxSelect: rem,
        title: '从历史素材选择多图参考'
      })
      return
    }
    setHistoryPicker({
      target: 'upscale',
      allowedTypes: upMediaMode === 'image' ? ['image'] : ['video'],
      defaultType: upMediaMode === 'image' ? 'image' : 'video',
      multiple: false,
      maxSelect: 1,
      title: upMediaMode === 'image' ? '从历史素材选择待超清图片' : '从历史素材选择待超清视频'
    })
  }

  const handleHistoryPicked = (picked: HistoryAssetItem[]) => {
    if (!historyPicker || picked.length === 0) return
    const target = historyPicker.target
    setRefLabels((prev) => {
      const next = { ...prev }
      for (const it of picked) {
        if (!next[it.relPath]) next[it.relPath] = it.filename
      }
      return next
    })
    if (target === 'firstFrame') {
      setFirstFramePath(picked[0].relPath)
      pushToast('success', '已从历史素材载入首帧图')
      return
    }
    if (target === 'lastFrame') {
      setLastFramePath(picked[0].relPath)
      pushToast('success', '已从历史素材载入尾帧图')
      return
    }
    if (target === 'imgSrc') {
      setImgMode('edit')
      setImgSrcPath(picked[0].relPath)
      pushToast('success', '已从历史素材载入编辑原图')
      return
    }
    if (target === 'imgRefs') {
      setImgRefPaths((prev) =>
        Array.from(new Set([...prev, ...picked.map((x) => x.relPath)])).slice(0, 4)
      )
      pushToast('success', `已添加 ${picked.length} 张历史参考图`)
      return
    }
    if (target === 'upscale') {
      setUpSourcePath(picked[0].relPath)
      pushToast('success', upMediaMode === 'image' ? '已载入待超清图片' : '已载入待超清视频')
      return
    }
    // omni
    const imgs = picked.filter((x) => x.mediaType === 'image').map((x) => x.relPath)
    const vids = picked.filter((x) => x.mediaType === 'video').map((x) => x.relPath)
    const auds = picked.filter((x) => x.mediaType === 'audio').map((x) => x.relPath)
    if (imgs.length) {
      setRefPaths((prev) => Array.from(new Set([...prev, ...imgs])).slice(0, QUICK_OMNI_LIMITS.image))
    }
    if (vids.length) {
      setRefVideoPaths((prev) =>
        Array.from(new Set([...prev, ...vids])).slice(0, QUICK_OMNI_LIMITS.video)
      )
    }
    if (auds.length) {
      setRefAudioPaths((prev) =>
        Array.from(new Set([...prev, ...auds])).slice(0, QUICK_OMNI_LIMITS.audio)
      )
    }
    pushToast('success', `已从历史素材添加 ${picked.length} 份参考文件`)
  }

  // WebUI 浏览器 HTML5 拖放上传支持（自动按当前模式载入首尾帧 / 全能参考 / 修图原图 / 超清视频）
  const handleQuickDroppedFiles = async (files: File[]) => {
    if (files.length === 0) return
    setStagingRefs(true)
    try {
      const uploadedPaths = await uploadBrowserFiles(files)
      if (uploadedPaths.length === 0) return
      const classifyExt = (p: string): DirectorAssetKind | null => {
        const ext = p.split('.').pop()?.toLowerCase() || ''
        if (['png', 'jpg', 'jpeg', 'webp', 'bmp'].includes(ext)) return 'image'
        if (['mp4', 'mov', 'mkv', 'webm', 'avi'].includes(ext)) return 'video'
        if (['wav', 'mp3', 'flac', 'aac', 'm4a', 'ogg'].includes(ext)) return 'audio'
        return null
      }

      if (tab === 'image') {
        const firstImg = uploadedPaths.find((p) => classifyExt(p) === 'image')
        if (!firstImg) {
          pushToast('info', '图片创作请拖入图片文件')
          return
        }
        const staged = await stagePickedMedia(firstImg)
        setImgMode('edit')
        setImgSrcPath(staged)
        pushToast('success', '已载入编辑原图')
        return
      }

      if (tab === 'upscale') {
        const firstMedia = uploadedPaths.find(
          (p) => classifyExt(p) === 'video' || classifyExt(p) === 'image'
        )
        if (!firstMedia) {
          pushToast('info', '超清放大请拖入视频（MP4/MOV）或图片（PNG/JPG/WebP）文件')
          return
        }
        const staged = await stagePickedMedia(firstMedia)
        setUpSourcePath(staged)
        pushToast('success', isImagePath(staged) ? '已载入待超清图片' : '已载入待超清视频')
        return
      }

      // 视频页
      const imgUploads = uploadedPaths.filter((p) => classifyExt(p) === 'image')
      const vidUploads = uploadedPaths.filter((p) => classifyExt(p) === 'video')
      const audUploads = uploadedPaths.filter((p) => classifyExt(p) === 'audio')
      if (imgUploads.length + vidUploads.length + audUploads.length === 0) {
        pushToast('info', '仅支持拖入图片、视频或音频文件')
        return
      }

      if (
        vidRefMode === 'keyframes' &&
        vidUploads.length === 0 &&
        audUploads.length === 0 &&
        imgUploads.length <= 2
      ) {
        const stagedImgs = await Promise.all(imgUploads.map(stagePickedMedia))
        if (!firstFramePath && stagedImgs[0]) {
          setFirstFramePath(stagedImgs[0])
          if (stagedImgs[1]) setLastFramePath(stagedImgs[1])
        } else if (stagedImgs[0]) {
          setLastFramePath(stagedImgs[0])
        }
        pushToast('success', '已载入首尾帧参考图')
        return
      }

      if (vidRefMode === 'none') {
        if (imgUploads.length === 1 && vidUploads.length === 0 && audUploads.length === 0) {
          const staged = await stagePickedMedia(imgUploads[0])
          setVidRefMode('keyframes')
          setFirstFramePath(staged)
          pushToast('success', '已自动切换首尾帧模式并载入首帧图')
          return
        }
        setVidRefMode('omni')
      }

      const stagedImgs = await Promise.all(
        imgUploads.slice(0, Math.max(0, QUICK_OMNI_LIMITS.image - refPaths.length)).map(stagePickedMedia)
      )
      const stagedVids = await Promise.all(
        vidUploads
          .slice(0, Math.max(0, QUICK_OMNI_LIMITS.video - refVideoPaths.length))
          .map(stagePickedMedia)
      )
      const stagedAuds = await Promise.all(
        audUploads
          .slice(0, Math.max(0, QUICK_OMNI_LIMITS.audio - refAudioPaths.length))
          .map(stagePickedMedia)
      )
      if (stagedImgs.length) setRefPaths((prev) => [...prev, ...stagedImgs])
      if (stagedVids.length) setRefVideoPaths((prev) => [...prev, ...stagedVids])
      if (stagedAuds.length) setRefAudioPaths((prev) => [...prev, ...stagedAuds])
      const total = stagedImgs.length + stagedVids.length + stagedAuds.length
      if (total > 0) {
        pushToast('success', `已拖入 ${total} 份参考素材`)
      }
    } catch (err) {
      pushToast('error', String(err))
    } finally {
      setStagingRefs(false)
    }
  }

  // 支持从底部「最近快速创作」直接拖入当前创作页（零重复上传）
  const handleDroppedQuickItem = (item: Pick<QuickOutputItem, 'kind' | 'relPath' | 'prompt'>) => {
    const isImage = item.kind === 'image' || isImagePath(item.relPath)
    const isVideo = !isImage && (item.kind === 'video' || item.kind === 'upscale')

    if (tab === 'upscale') {
      if (!isVideo && !isImage) {
        pushToast('info', '超清放大请拖入视频或图片作品')
        return
      }
      setUpSourcePath(item.relPath)
      pushToast('success', isImage ? '已载入待超清图片' : '已载入待超清视频')
      return
    }

    if (tab === 'image') {
      if (!isImage) {
        pushToast('info', '图片创作请拖入图片作品')
        return
      }
      setImgMode('edit')
      setImgSrcPath(item.relPath)
      pushToast('success', '已载入编辑原图')
      return
    }

    // 视频创作页
    if (isImage) {
      if (vidRefMode === 'keyframes') {
        if (!firstFramePath) setFirstFramePath(item.relPath)
        else setLastFramePath(item.relPath)
        pushToast('success', '已载入首尾帧图片')
        return
      }
      if (vidRefMode === 'none') {
        setVidRefMode('keyframes')
        setFirstFramePath(item.relPath)
        pushToast('success', '已切换首尾帧并载入首帧图')
        return
      }
      if (refPaths.includes(item.relPath)) {
        pushToast('info', '该图片已在参考列表中')
        return
      }
      if (refPaths.length >= QUICK_OMNI_LIMITS.image) {
        pushToast('info', `参考图片已达模型上限（${QUICK_OMNI_LIMITS.image} 个）`)
        return
      }
      setRefPaths((prev) => [...prev, item.relPath])
      pushToast('success', '已加入参考图片')
      return
    }

    if (isVideo) {
      if (vidRefMode !== 'omni') setVidRefMode('omni')
      if (refVideoPaths.includes(item.relPath)) {
        pushToast('info', '该视频已在参考列表中')
        return
      }
      if (refVideoPaths.length >= QUICK_OMNI_LIMITS.video) {
        pushToast('info', `参考视频已达模型上限（${QUICK_OMNI_LIMITS.video} 个）`)
        return
      }
      setRefVideoPaths((prev) => [...prev, item.relPath])
      pushToast('success', '已加入参考视频')
    }
  }

  useEffect(() => {
    let dragDepth = 0
    let internalDomDrag = false

    const isInsideRecentDrawer = (target: EventTarget | null) =>
      target instanceof Node && Boolean(recentDrawerRef.current?.contains(target))

    const isQuickItemDrag = (dt: DataTransfer | null) =>
      Boolean(draggingQuickItemRef.current || dt?.types?.includes(QUICK_ITEM_MIME))

    const isExternalFileDrag = (dt: DataTransfer | null) =>
      !isDesktop &&
      !internalDomDrag &&
      !isQuickItemDrag(dt) &&
      Boolean(dt?.types?.includes('Files'))

    const onDragStart = () => {
      internalDomDrag = true
    }
    const onDragEnd = () => {
      internalDomDrag = false
      dragDepth = 0
      setDragHovering(false)
      setQuickDropHover(false)
      draggingQuickItemRef.current = null
      setDraggingQuickItem(null)
    }
    const onDragEnter = (e: DragEvent) => {
      if (isQuickItemDrag(e.dataTransfer)) {
        if (!isInsideRecentDrawer(e.target)) {
          e.preventDefault()
          setQuickDropHover(true)
        } else {
          setQuickDropHover(false)
        }
        return
      }
      if (!isExternalFileDrag(e.dataTransfer)) return
      e.preventDefault()
      dragDepth += 1
      setDragHovering(true)
    }
    const onDragOver = (e: DragEvent) => {
      if (isQuickItemDrag(e.dataTransfer)) {
        if (!isInsideRecentDrawer(e.target)) {
          e.preventDefault()
          if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
          setQuickDropHover(true)
        } else {
          setQuickDropHover(false)
        }
        return
      }
      if (!isExternalFileDrag(e.dataTransfer)) return
      e.preventDefault()
    }
    const onDragLeave = (e: DragEvent) => {
      if (isQuickItemDrag(e.dataTransfer)) {
        if (!e.relatedTarget) setQuickDropHover(false)
        return
      }
      if (!isExternalFileDrag(e.dataTransfer)) return
      e.preventDefault()
      dragDepth = Math.max(0, dragDepth - 1)
      if (dragDepth === 0) setDragHovering(false)
    }
    const onDrop = (e: DragEvent) => {
      if (isQuickItemDrag(e.dataTransfer)) {
        const insideDrawer = isInsideRecentDrawer(e.target)
        let payload: Pick<QuickOutputItem, 'kind' | 'relPath' | 'prompt'> | null =
          draggingQuickItemRef.current
        const raw = e.dataTransfer?.getData(QUICK_ITEM_MIME)
        if (raw) {
          try {
            payload = JSON.parse(raw) as Pick<QuickOutputItem, 'kind' | 'relPath' | 'prompt'>
          } catch {
            // fallback to ref
          }
        }
        internalDomDrag = false
        dragDepth = 0
        setDragHovering(false)
        setQuickDropHover(false)
        draggingQuickItemRef.current = null
        setDraggingQuickItem(null)
        if (!insideDrawer && payload?.relPath) {
          e.preventDefault()
          handleDroppedQuickItem(payload)
        }
        return
      }
      if (internalDomDrag) {
        internalDomDrag = false
        dragDepth = 0
        setDragHovering(false)
        return
      }
      if (isDesktop || !e.dataTransfer?.files?.length) return
      e.preventDefault()
      dragDepth = 0
      setDragHovering(false)
      void handleQuickDroppedFiles(Array.from(e.dataTransfer.files))
    }
    window.addEventListener('dragstart', onDragStart, true)
    window.addEventListener('dragend', onDragEnd, true)
    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragstart', onDragStart, true)
      window.removeEventListener('dragend', onDragEnd, true)
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDesktop, tab, vidRefMode, firstFramePath, refPaths, refVideoPaths, refAudioPaths])

  return (
    <div className="relative flex min-h-0 flex-1 overflow-hidden">
      {dragHovering && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-blue-600/12 backdrop-blur-[2px]">
          <div className="flex flex-col items-center gap-2.5 rounded-2xl border-2 border-dashed border-[var(--studio-accent)] bg-[var(--studio-surface)]/95 px-8 py-6 shadow-2xl">
            <IconCloudUpload className="size-10 text-[var(--studio-accent)]" />
            <div className="text-base font-semibold text-foreground">松开上传并载入素材</div>
            <div className="text-xs text-muted-foreground">
              {tab === 'image'
                ? '将自动载入为编辑原图'
                : tab === 'upscale'
                  ? '将自动载入为待超清视频或图片'
                  : '自动载入首尾帧或全能参考素材'}
            </div>
          </div>
        </div>
      )}
      {/* 左侧创作控制面板 */}
      <aside className="flex w-[430px] shrink-0 flex-col border-r border-[var(--studio-border)] bg-[var(--studio-surface)]">
        <div className="border-b border-[var(--studio-border)] p-4">
          <Tabs value={tab} onValueChange={(v) => setTab(v as QuickMode)}>
            <TabsList className="grid w-full grid-cols-3">
              <TabsTrigger value="video" className="gap-1.5">
                <IconMovie className="size-4.5" />
                视频创作
              </TabsTrigger>
              <TabsTrigger value="image" className="gap-1.5">
                <IconPhoto className="size-4.5" />
                图片创作
              </TabsTrigger>
              <TabsTrigger value="upscale" className="gap-1.5">
                <IconSparkles className="size-4.5" />
                超清放大
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        <div className="flex-1 overflow-y-auto p-5 flex flex-col gap-5">
          {tab === 'video' && (
            <>
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-sm font-semibold text-foreground">画面与动作描述</label>
                  <PromptOptimizeButton
                    value={vidPrompt}
                    onChange={setVidPrompt}
                    kind="video"
                    video={{
                      durationSec: vidDuration,
                      fps: 24,
                      muted: vidAudio === 'mute',
                      first: vidRefMode === 'keyframes' ? firstFramePath : null,
                      last: vidRefMode === 'keyframes' ? lastFramePath : null,
                      refs: vidRefMode === 'omni' ? [
                        ...refPaths.map((path, i) => ({ kind: 'image' as const, slot: i + 1, path })),
                        ...refVideoPaths.map((_, i) => ({ kind: 'video' as const, slot: i + 1 })),
                        ...refAudioPaths.map((_, i) => ({ kind: 'audio' as const, slot: i + 1 }))
                      ] : []
                    }}
                  />
                </div>
                {vidRefMode === 'omni' ? (
                  <MentionPromptEditor
                    ref={quickMentionRef}
                    value={vidPrompt}
                    onChange={setVidPrompt}
                    mentions={quickMentionItems}
                    compact
                    resizable
                    defaultHeight={132}
                    minHeight={96}
                    maxHeight={420}
                    showCameraChips={false}
                    showMentionButton
                    emptyMentionsText="请先在下方参考素材区添加图片、视频或音频"
                    placeholder="描述画面构图、动作、运镜与对白；输入 @ 引用已添加的图片、视频或音频…"
                  />
                ) : (
                  <Textarea
                    resizable
                    defaultHeight={132}
                    minHeight={96}
                    maxHeight={420}
                    value={vidPrompt}
                    onChange={(e) => setVidPrompt(e.target.value)}
                    placeholder="一句话描述你想生成的视频画面、运镜、声音或对白，例如：雨夜东京街头，少女撑透明雨伞缓缓回头微笑，霓虹灯在雨滴中闪烁，电影级胶片质感…"
                    className="text-[15.5px] leading-relaxed"
                  />
                )}
              </div>

              {/* 参考模式互斥切换（文生视频 / 首尾帧 / 全能参考） */}
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-foreground">参考模式</span>
                  <span className="text-xs text-muted-foreground">
                    {vidRefMode === 'none'
                      ? '纯文本驱动'
                      : vidRefMode === 'keyframes'
                        ? '首帧图生 / 首尾帧过渡'
                        : '图 / 音 / 视多模态参考'}
                  </span>
                </div>

                <Tabs
                  value={vidRefMode}
                  onValueChange={(v) => setVidRefMode(v as QuickVideoRefMode)}
                >
                  <TabsList className="grid w-full grid-cols-3">
                    <TabsTrigger value="none">文生视频</TabsTrigger>
                    <TabsTrigger value="keyframes">
                      首尾帧
                      {(firstFramePath || lastFramePath) && (
                        <span className="ml-1 size-1.5 rounded-full bg-[var(--studio-accent)]" />
                      )}
                    </TabsTrigger>
                    <TabsTrigger value="omni">
                      全能参考
                      {totalOmniRefs > 0 && (
                        <span className="ml-1 text-[11px] font-mono tabular-nums text-[var(--studio-accent)]">
                          {totalOmniRefs}
                        </span>
                      )}
                    </TabsTrigger>
                  </TabsList>
                </Tabs>

                {vidRefMode === 'keyframes' && (
                  <div className="grid grid-cols-2 gap-2.5">
                    {(
                      [
                        {
                          key: 'first',
                          label: '首帧图',
                          path: firstFramePath,
                          setPath: setFirstFramePath
                        },
                        {
                          key: 'last',
                          label: '尾帧图（选填）',
                          path: lastFramePath,
                          setPath: setLastFramePath
                        }
                      ] as const
                    ).map((slot) => {
                      const url = previewUrlForPath(slot.path)
                      return (
                        <div
                          key={slot.key}
                          className="group relative aspect-video overflow-hidden rounded-xl border border-dashed border-[var(--studio-border-strong)] bg-[var(--studio-surface-2)]/50 transition hover:border-[var(--studio-accent)]"
                        >
                          {slot.path ? (
                            <>
                              {url ? (
                                <div
                                  onClick={() =>
                                    openMediaLightbox({
                                      url,
                                      kind: 'image',
                                      title: slot.label
                                    })
                                  }
                                  className="size-full cursor-zoom-in"
                                >
                                  <StudioImage
                                    src={thumbUrlForPath(slot.path, 400) || url}
                                    fallbackSrc={url}
                                    fallbackLabel="参考图加载失败"
                                    alt={slot.label}
                                    loading="lazy"
                                    draggable={false}
                                    className="size-full object-cover"
                                  />
                                </div>
                              ) : (
                                <div className="flex size-full flex-col items-center justify-center gap-1 p-2 text-center text-xs text-muted-foreground">
                                  <IconPhoto className="size-5 text-[var(--studio-accent)]" />
                                  <span className="max-w-full truncate">{shortName(slot.path)}</span>
                                </div>
                              )}
                              <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 via-black/30 to-transparent px-2.5 py-1.5 text-[11px] font-medium text-white">
                                {slot.label}
                              </div>
                              <div className="absolute right-1.5 top-1.5 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                                <button
                                  type="button"
                                  title="从历史选择"
                                  onClick={() =>
                                    openHistoryPicker(slot.key === 'first' ? 'firstFrame' : 'lastFrame')
                                  }
                                  className="flex size-6 items-center justify-center rounded-md bg-black/65 text-white hover:bg-blue-600 cursor-pointer"
                                >
                                  <IconHistory className="size-3.5" />
                                </button>
                                <button
                                  type="button"
                                  title="更换图片"
                                  onClick={async () => {
                                    const res = await telaApi.pickMediaFiles('image', false)
                                    if (res[0]) slot.setPath(await stagePickedMedia(res[0]))
                                  }}
                                  className="flex size-6 items-center justify-center rounded-md bg-black/65 text-white hover:bg-black/85 cursor-pointer"
                                >
                                  <IconUpload className="size-3.5" />
                                </button>
                                <button
                                  type="button"
                                  title="移除"
                                  onClick={() => slot.setPath(null)}
                                  className="flex size-6 items-center justify-center rounded-md bg-black/65 text-white hover:bg-rose-600 cursor-pointer"
                                >
                                  <IconX className="size-3.5" />
                                </button>
                              </div>
                            </>
                          ) : (
                            <div className="flex size-full flex-col items-center justify-center gap-1.5 p-2.5 text-muted-foreground">
                              <button
                                type="button"
                                onClick={async () => {
                                  const res = await telaApi.pickMediaFiles('image', false)
                                  if (res[0]) slot.setPath(await stagePickedMedia(res[0]))
                                }}
                                className="flex flex-col items-center gap-1 transition hover:text-foreground cursor-pointer"
                              >
                                <IconPlus className="size-4.5 text-[var(--studio-accent)]" />
                                <span className="text-xs font-medium">{slot.label}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  openHistoryPicker(slot.key === 'first' ? 'firstFrame' : 'lastFrame')
                                }
                                className="inline-flex items-center gap-1 rounded-full bg-[var(--studio-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--studio-accent)] hover:bg-blue-500/12 cursor-pointer"
                              >
                                <IconHistory className="size-3" />
                                历史选择
                              </button>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}

                {vidRefMode === 'omni' && (
                  <ShotReferenceSection
                    title="参考素材"
                    usage={{
                      image: { count: refPaths.length, limit: QUICK_OMNI_LIMITS.image },
                      video: { count: refVideoPaths.length, limit: QUICK_OMNI_LIMITS.video },
                      audio: { count: refAudioPaths.length, limit: QUICK_OMNI_LIMITS.audio }
                    }}
                    images={omniImageItems}
                    videos={omniVideoItems}
                    audios={omniAudioItems}
                    allowVideoRef
                    showEmptyPlaceholder
                    emptyHint="支持图片 / 视频 / 音频各最多 16 个"
                    uploading={stagingRefs}
                    onAddKind={(kind) => void handleAddOmniRef(kind)}
                    onPickHistory={(kind) => openHistoryPicker('omni', kind)}
                    onRemoveKind={handleRemoveOmniRef}
                    onInsertMention={handleInsertOmniMention}
                    onClearAll={handleClearAllOmniRefs}
                  />
                )}
              </div>

              {/* 画幅与时长 */}
              <div className="flex flex-col gap-2">
                <span className="text-sm font-semibold text-foreground">画幅比例</span>
                <div className="grid grid-cols-5 gap-1.5">
                  {QUICK_RATIO_OPTIONS.map((opt) => {
                    const active = vidRatio === opt.value
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setVidRatio(opt.value)}
                        className={cn(
                          'flex flex-col items-center justify-center gap-1 rounded-xl py-2 px-1 text-[12px] font-medium tabular-nums transition cursor-pointer',
                          active
                            ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)] shadow-xs'
                            : 'bg-[var(--studio-surface-2)] text-muted-foreground hover:bg-[var(--studio-surface-3)] hover:text-foreground'
                        )}
                      >
                        <AspectRatioFrameIcon
                          iconW={opt.iconW}
                          iconH={opt.iconH}
                          active={active}
                        />
                        <span className="leading-none">{opt.value}</span>
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="flex flex-col gap-2.5 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40 p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-foreground">时长</span>
                    {vidDuration > AUTO_WINDOW_THRESHOLD_SEC && (
                      <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-medium">
                        长镜滑窗
                      </Badge>
                    )}
                  </div>
                  <span className="font-mono text-xs tabular-nums text-muted-foreground">
                    {vidDuration}s · {snapMinimaxFrames(vidDuration, 24)}帧
                  </span>
                </div>
                <Slider
                  min={3}
                  max={MAX_SHOT_DURATION_SEC}
                  step={1}
                  value={[Math.min(MAX_SHOT_DURATION_SEC, Math.max(3, vidDuration))]}
                  onValueChange={([v]) => setVidDuration(v)}
                />
                <div className="grid grid-cols-5 gap-1.5">
                  {[5, 10, 15, 20, 30].map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      onClick={() => setVidDuration(sec)}
                      className={cn(
                        'rounded-lg py-1.5 text-xs font-semibold tabular-nums transition cursor-pointer',
                        vidDuration === sec
                          ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]'
                          : 'bg-[var(--studio-surface)] text-muted-foreground hover:text-foreground'
                      )}
                    >
                      {sec}s
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <span className="text-sm font-semibold text-foreground">声音轨</span>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setVidAudio('generate')}
                    className={cn(
                      'inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition cursor-pointer',
                      vidAudio === 'generate'
                        ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]'
                        : 'bg-[var(--studio-surface-2)] text-muted-foreground'
                    )}
                  >
                    <IconVolume className="size-4" />
                    AI 立体声
                  </button>
                  <button
                    type="button"
                    onClick={() => setVidAudio('mute')}
                    className={cn(
                      'inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition cursor-pointer',
                      vidAudio === 'mute'
                        ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]'
                        : 'bg-[var(--studio-surface-2)] text-muted-foreground'
                    )}
                  >
                    <IconVolumeOff className="size-4" />
                    静音
                  </button>
                </div>
              </div>

              {/* 4 档画质预设 */}
              <div className="flex flex-col gap-2">
                <span className="text-sm font-semibold text-foreground">出片档位</span>
                <div className="grid grid-cols-2 gap-2">
                  {QUALITY_PRESETS.map((q) => {
                    const active = vidPreset === q.key
                    const missingVsr = q.key === 'master_vsr' && Boolean(doctor) && !hasRelayvsr
                    return (
                      <button
                        key={q.key}
                        type="button"
                        onClick={() => setVidPreset(q.key)}
                        className={cn(
                          'flex flex-col gap-0.5 rounded-xl border p-3 text-left transition cursor-pointer',
                          active
                            ? 'border-[var(--studio-accent)] bg-blue-500/8 ring-1 ring-blue-500/20'
                            : 'border-[var(--studio-border)] bg-[var(--studio-surface-2)]/45 hover:bg-[var(--studio-surface-2)]',
                          missingVsr && 'opacity-70'
                        )}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-sm font-semibold text-foreground">{q.label}</span>
                          <Badge variant={missingVsr ? 'warning' : active ? 'accent' : 'secondary'}>
                            {missingVsr ? '需装超分' : q.badge}
                          </Badge>
                        </div>
                        <span className="text-xs text-muted-foreground line-clamp-1 mt-0.5">{q.desc}</span>
                      </button>
                    )
                  })}
                </div>

                {vidPreset === 'turbo_draft' && hasExtraTurboEngines && (
                  <div className="mt-1 flex flex-col gap-1.5 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/35 p-2.5">
                    <span className="text-xs font-medium text-muted-foreground">加速引擎</span>
                    <div className="flex flex-wrap gap-1.5">
                      {(
                        [
                          { key: 'auto' as const, label: '默认', show: true, disabled: false },
                          { key: 'anyflow2' as const, label: 'AnyFlow 4步', show: hasAnyflow2, disabled: false },
                          {
                            key: 'pih3_4step' as const,
                            label: 'π-H3 4步',
                            show: hasPih34step,
                            disabled: vidDuration > AUTO_WINDOW_THRESHOLD_SEC
                          },
                          {
                            key: 'pih3_2step' as const,
                            label: 'π-H3 2步',
                            show: hasPih32step,
                            disabled: vidDuration > AUTO_WINDOW_THRESHOLD_SEC
                          },
                          {
                            key: 'fasth3' as const,
                            label: 'FastH3 8步',
                            show: hasFasth3,
                            disabled: vidRefMode === 'keyframes'
                          }
                        ] as const
                      )
                        .filter((x) => x.show)
                        .map((opt) => (
                          <button
                            key={opt.key}
                            type="button"
                            disabled={opt.disabled}
                            title={
                              opt.disabled
                                ? opt.key === 'fasth3'
                                  ? '首尾帧模式请使用 FL2VA 默认加速'
                                  : '仅支持 ≤15s 单段生成，超过 15s 自动回退标准滑窗'
                                : undefined
                            }
                            onClick={() => setVidTurboEngine(opt.key)}
                            className={cn(
                              'rounded-lg px-2.5 py-1 text-xs font-medium transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed',
                              vidTurboEngine === opt.key
                                ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]'
                                : 'bg-[var(--studio-surface)] text-muted-foreground hover:text-foreground'
                            )}
                          >
                            {opt.label}
                          </button>
                        ))}
                    </div>
                  </div>
                )}

                {hasLatentUpscaler3d && vidPreset !== 'master_vsr' && (
                  <div className="mt-1 flex items-center justify-between rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/35 px-3 py-2 text-xs">
                    <span className="font-medium text-foreground">潜空间 3D 2x 精修</span>
                    <Switch checked={vidLatentUpscale} onCheckedChange={setVidLatentUpscale} />
                  </div>
                )}

                {hasCodecopsd &&
                  vidRefMode === 'omni' &&
                  refVideoPaths.length > 0 &&
                  vidDuration <= AUTO_WINDOW_THRESHOLD_SEC && (
                    <div className="mt-1 flex items-center justify-between rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/35 px-3 py-2 text-xs">
                      <span className="font-medium text-foreground">参考视频加速 (CodecOPSD)</span>
                      <Switch checked={vidCodecOpsd} onCheckedChange={setVidCodecOpsd} />
                    </div>
                  )}

                <div className="mt-1 flex items-center justify-between gap-3 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/35 px-3 py-2 text-xs">
                  <span className="shrink-0 font-medium text-foreground">随机种子</span>
                  <Input
                    type="number"
                    min={1}
                    value={vidSeed}
                    onChange={(e) => setVidSeed(e.target.value)}
                    placeholder="留空每次随机"
                    className="h-7.5 w-36 text-right font-mono text-xs tabular-nums"
                  />
                </div>
              </div>
            </>
          )}

          {tab === 'image' && (
            <>
              <Tabs value={imgMode} onValueChange={(v) => setImgMode(v as 'generate' | 'edit')}>
                <TabsList className="grid w-full grid-cols-2">
                  <TabsTrigger value="generate">文生图</TabsTrigger>
                  <TabsTrigger value="edit">图片编辑</TabsTrigger>
                </TabsList>
              </Tabs>

              {(hasH3Image || hasIdeogram) && (
                <div className="flex flex-col gap-1.5">
                  <span className="text-sm font-semibold text-foreground">生图模型</span>
                  <div className="text-[11px] leading-4 text-muted-foreground">
                    {effectiveImgIsIdeogram
                      ? 'Ideogram 4.6 · Qwen3-VL 8B · Flux.2 VAE'
                      : 'H3 图片 · Qwen3-VL 32B · H3 Image VAE'}
                  </div>
                  <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-[var(--studio-surface-2)] p-1 text-xs font-semibold">
                    {(
                      [
                        { key: 'auto' as const, label: '自动推荐', ready: true },
                        { key: 'h3_image' as const, label: 'H3 16MP', ready: hasH3Image },
                        { key: 'ideogram' as const, label: 'Ideogram 4.6', ready: hasIdeogram }
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.key}
                        type="button"
                        disabled={!opt.ready}
                        onClick={() => {
                          setImgModel(opt.key)
                          if (opt.key === 'ideogram' && imgMp > 4.0) setImgMp(4.0)
                        }}
                        className={cn(
                          'rounded-lg py-1.5 transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed',
                          imgModel === opt.key
                            ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]'
                            : 'text-muted-foreground hover:text-foreground'
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {imgMode === 'edit' && (
                <div className="flex flex-col gap-2.5">
                  {imgSrcPath && previewUrlForPath(imgSrcPath) ? (
                    <div
                      className={cn(
                        'group relative aspect-video overflow-hidden rounded-xl border bg-[var(--studio-surface-2)] transition',
                        quickDropHover && draggingQuickItem?.kind === 'image'
                          ? 'border-[var(--studio-accent)] ring-2 ring-blue-500/25'
                          : 'border-[var(--studio-border)]'
                      )}
                    >
                      <div
                        onClick={() =>
                          openMediaLightbox({
                            url: previewUrlForPath(imgSrcPath),
                            kind: 'image',
                            title: '编辑原图'
                          })
                        }
                        className="size-full cursor-zoom-in"
                      >
                        <StudioImage
                          src={thumbUrlForPath(imgSrcPath, 480) || previewUrlForPath(imgSrcPath)}
                          fallbackSrc={previewUrlForPath(imgSrcPath)}
                          fallbackLabel="原图加载失败"
                          alt="编辑原图"
                          draggable={false}
                          className="size-full object-cover"
                        />
                      </div>
                      <div className="absolute right-2 top-2 flex items-center gap-1.5">
                        <Button
                          size="xs"
                          variant="secondary"
                          onClick={() => openHistoryPicker('imgSrc')}
                        >
                          <IconHistory className="size-3.5" />
                          历史选图
                        </Button>
                        <Button
                          size="xs"
                          variant="secondary"
                          onClick={async () => {
                            const files = await telaApi.pickMediaFiles('image', false)
                            if (files[0]) setImgSrcPath(await stagePickedMedia(files[0]))
                          }}
                        >
                          更换原图
                        </Button>
                        <button
                          type="button"
                          title="清除原图"
                          onClick={() => setImgSrcPath(null)}
                          className="flex size-7 items-center justify-center rounded-lg bg-black/65 text-white hover:bg-rose-600 cursor-pointer"
                        >
                          <IconX className="size-4" />
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2">
                      <div className="relative flex items-center">
                        <button
                          type="button"
                          onClick={async () => {
                            const files = await telaApi.pickMediaFiles('image', false)
                            if (files[0]) setImgSrcPath(await stagePickedMedia(files[0]))
                          }}
                          className={cn(
                            'flex flex-1 items-center justify-center gap-2 rounded-xl border border-dashed py-4 px-4 text-sm font-medium text-foreground transition cursor-pointer',
                            quickDropHover && draggingQuickItem?.kind === 'image'
                              ? 'border-[var(--studio-accent)] bg-blue-500/10 ring-2 ring-blue-500/20'
                              : 'border-[var(--studio-border-strong)] bg-[var(--studio-surface-2)]/45 hover:border-[var(--studio-accent)]'
                          )}
                        >
                          <IconUpload className="size-5 shrink-0 text-[var(--studio-accent)]" />
                          <span className="truncate max-w-[260px]">
                            {quickDropHover && draggingQuickItem?.kind === 'image'
                              ? '松开载入此图片'
                              : imgSrcPath
                                ? shortName(imgSrcPath)
                                : '选择或拖入需要编辑的原图'}
                          </span>
                        </button>
                        {imgSrcPath && (
                          <button
                            type="button"
                            title="清除原图"
                            onClick={() => setImgSrcPath(null)}
                            className="absolute right-2.5 rounded-md p-1 text-muted-foreground hover:bg-[var(--studio-surface-3)] hover:text-rose-500 cursor-pointer"
                          >
                            <IconX className="size-4" />
                          </button>
                        )}
                      </div>
                      <Button
                        size="xs"
                        variant="secondary"
                        onClick={() => openHistoryPicker('imgSrc')}
                        className="w-full"
                      >
                        <IconHistory className="size-3.5 text-[var(--studio-accent)]" />
                        从历史上传 / 生成记录中选择原图
                      </Button>
                    </div>
                  )}
                  {effectiveImgIsIdeogram && (
                    <div className="flex items-center justify-between rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/50 px-3.5 py-2.5 text-sm">
                      <span>保持原图背景不变</span>
                      <Switch checked={imgSnapback} onCheckedChange={setImgSnapback} />
                    </div>
                  )}
                </div>
              )}

              {(effectiveImgIsIdeogram || imgMode === 'edit') && (
                <div className="flex flex-col gap-2 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/35 p-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-foreground">多参考图融合（选填，最多 4 张）</span>
                    {imgRefPaths.length < 4 && (
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => openHistoryPicker('imgRefs')}
                          className="inline-flex items-center gap-1 font-medium text-muted-foreground hover:text-[var(--studio-accent)] cursor-pointer"
                        >
                          <IconHistory className="size-3.5" />
                          历史选
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const files = await telaApi.pickMediaFiles('image', true)
                            if (!files.length) return
                            const rem = Math.max(0, 4 - imgRefPaths.length)
                            const staged = await Promise.all(files.slice(0, rem).map(stagePickedMedia))
                            setImgRefPaths((prev) => Array.from(new Set([...prev, ...staged])).slice(0, 4))
                          }}
                          className="inline-flex items-center gap-1 font-medium text-[var(--studio-accent)] hover:underline cursor-pointer"
                        >
                          <IconPlus className="size-3.5" />
                          添加
                        </button>
                      </div>
                    )}
                  </div>
                  {imgRefPaths.length > 0 && (
                    <div className="grid grid-cols-4 gap-2">
                      {imgRefPaths.map((rp) => (
                        <div
                          key={rp}
                          className="group relative aspect-square overflow-hidden rounded-lg border border-[var(--studio-border)] bg-[var(--studio-surface)]"
                        >
                          <StudioImage
                            src={thumbUrlForPath(rp, 240) || previewUrlForPath(rp)}
                            fallbackSrc={previewUrlForPath(rp)}
                            compact
                            alt=""
                            loading="lazy"
                            draggable={false}
                            className="size-full object-cover"
                          />
                          <button
                            type="button"
                            onClick={() => setImgRefPaths((prev) => prev.filter((x) => x !== rp))}
                            className="absolute right-1 top-1 flex size-5 items-center justify-center rounded-full bg-black/70 text-white opacity-0 group-hover:opacity-100 hover:bg-rose-600 cursor-pointer"
                          >
                            <IconX className="size-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-sm font-semibold text-foreground">
                    {imgMode === 'edit' ? '修改描述' : '画面描述'}
                  </label>
                  <PromptOptimizeButton
                    value={imgPrompt}
                    onChange={setImgPrompt}
                    kind={effectiveImgIsIdeogram ? 'ideogram' : 'image'}
                  />
                </div>
                <Textarea
                  resizable
                  defaultHeight={132}
                  minHeight={96}
                  maxHeight={420}
                  value={imgPrompt}
                  onChange={(e) => setImgPrompt(e.target.value)}
                  placeholder={
                    imgMode === 'edit'
                      ? '例如：把外套换成黑色皮衣，黄昏暖光，其余人脸和背景保持不变'
                      : '例如：中画幅电影剧照，雨后玻璃窗前的咖啡馆，温暖琥珀灯光，85mm 浅景深'
                  }
                  className="text-[15.5px] leading-relaxed"
                />
              </div>

              <div className="flex flex-col gap-2">
                <span className="text-sm font-semibold text-foreground">画幅比例</span>
                <div className="grid grid-cols-5 gap-1.5">
                  {QUICK_RATIO_OPTIONS.map((opt) => {
                    const active = imgRatio === opt.value
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setImgRatio(opt.value)}
                        className={cn(
                          'flex flex-col items-center justify-center gap-1 rounded-xl py-2 px-1 text-[12px] font-medium tabular-nums transition cursor-pointer',
                          active
                            ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)] shadow-xs'
                            : 'bg-[var(--studio-surface-2)] text-muted-foreground hover:bg-[var(--studio-surface-3)] hover:text-foreground'
                        )}
                      >
                        <AspectRatioFrameIcon
                          iconW={opt.iconW}
                          iconH={opt.iconH}
                          active={active}
                        />
                        <span className="leading-none">{opt.value}</span>
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <span className="text-sm font-semibold text-foreground">输出分辨率</span>
                <div
                  className={cn(
                    'grid gap-2',
                    effectiveImgIsH3Image ? 'grid-cols-5' : 'grid-cols-3'
                  )}
                >
                  {(effectiveImgIsH3Image
                    ? [
                        { mp: 1.0, label: '1K' },
                        { mp: 2.2, label: '2K' },
                        { mp: 4.0, label: '4K' },
                        { mp: 8.0, label: '8MP' },
                        { mp: 16.0, label: '16MP' }
                      ]
                    : [
                        { mp: 1.0, label: '1K 标准' },
                        { mp: 2.2, label: '2K 高清' },
                        { mp: 4.0, label: '4K 超清' }
                      ]
                  ).map((opt) => (
                    <button
                      key={opt.mp}
                      type="button"
                      onClick={() => setImgMp(opt.mp)}
                      className={cn(
                        'rounded-xl py-2.5 text-[13px] font-semibold transition cursor-pointer',
                        (effectiveImgIsH3Image ? imgMp : Math.min(4.0, imgMp)) === opt.mp
                          ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]'
                          : 'bg-[var(--studio-surface-2)] text-muted-foreground hover:text-foreground'
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {/* 二次采样细化（H3-Image 优先单次潜空间放大二次采样；Ideogram 4.6 / 原尺寸走两轮串联精修） */}
                <div className="mt-1 flex flex-col gap-2.5 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/35 p-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="font-medium text-foreground">二次采样细化</span>
                      {imgSecondPass && (
                        <Badge variant="accent" className="px-1.5 py-0 text-[10.5px]">
                          {imgMode === 'generate' &&
                          !effectiveImgIsIdeogram &&
                          hasLatentUpscaler3d &&
                          imgSecondPassScale > 1.05
                            ? '潜空间放大'
                            : '两轮精修'}
                        </Badge>
                      )}
                    </div>
                    <Switch checked={imgSecondPass} onCheckedChange={setImgSecondPass} />
                  </div>

                  {imgSecondPass && (
                    <div className="flex flex-col gap-2.5 border-t border-[var(--studio-border)]/70 pt-2.5">
                      <div className="flex flex-col gap-1.5">
                        <span className="text-[11.5px] font-medium text-muted-foreground">二轮倍率</span>
                        <div className="grid grid-cols-3 gap-1.5">
                          {[
                            { val: 1, label: '1x 原尺寸' },
                            { val: 1.5, label: '1.5x' },
                            { val: 2, label: '2x' }
                          ].map((opt) => (
                            <button
                              key={opt.val}
                              type="button"
                              onClick={() => setImgSecondPassScale(opt.val)}
                              className={cn(
                                'rounded-lg py-1.5 text-xs font-semibold tabular-nums transition cursor-pointer',
                                imgSecondPassScale === opt.val
                                  ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]'
                                  : 'bg-[var(--studio-surface)] text-muted-foreground hover:text-foreground'
                              )}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="flex flex-col gap-1">
                        <div className="flex justify-between text-[11.5px]">
                          <span className="font-medium text-muted-foreground">精修重绘幅度</span>
                          <span className="font-mono tabular-nums text-foreground">
                            {imgSecondPassDenoise.toFixed(2)}
                          </span>
                        </div>
                        <Slider
                          min={0.15}
                          max={0.75}
                          step={0.05}
                          value={[imgSecondPassDenoise]}
                          onValueChange={([v]) => setImgSecondPassDenoise(v)}
                        />
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <span className="text-[11.5px] font-medium text-muted-foreground">二轮步数</span>
                        <div className="grid grid-cols-5 gap-1">
                          {[
                            { val: 0, label: '自动' },
                            { val: 4, label: '4步' },
                            { val: 6, label: '6步' },
                            { val: 8, label: '8步' },
                            { val: 12, label: '12步' }
                          ].map((opt) => (
                            <button
                              key={opt.val}
                              type="button"
                              onClick={() => setImgSecondPassSteps(opt.val)}
                              className={cn(
                                'rounded-lg py-1 text-[11.5px] font-medium tabular-nums transition cursor-pointer',
                                imgSecondPassSteps === opt.val
                                  ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]'
                                  : 'bg-[var(--studio-surface)] text-muted-foreground hover:text-foreground'
                              )}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <div className="mt-1 flex items-center justify-between gap-3 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/35 px-3 py-2 text-xs">
                  <span className="shrink-0 font-medium text-foreground">随机种子</span>
                  <Input
                    type="number"
                    min={1}
                    value={imgSeed}
                    onChange={(e) => setImgSeed(e.target.value)}
                    placeholder="留空每次随机"
                    className="h-7.5 w-36 text-right font-mono text-xs tabular-nums"
                  />
                </div>
              </div>
            </>
          )}

          {tab === 'upscale' && (
            <>
              <Tabs
                value={upMediaMode}
                onValueChange={(v) => setUpMediaMode(v as 'image' | 'video')}
              >
                <TabsList className="grid w-full grid-cols-2">
                  <TabsTrigger value="image">图片超清</TabsTrigger>
                  <TabsTrigger value="video">视频超清</TabsTrigger>
                </TabsList>
              </Tabs>

              <div className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold text-foreground">
                    {upMediaMode === 'image' ? '待超清图片' : '待超清视频'}
                  </span>
                  {upSourcePath && (
                    <button
                      type="button"
                      onClick={() => setUpSourcePath(null)}
                      className="text-xs text-muted-foreground hover:text-rose-500 cursor-pointer"
                    >
                      清除已选
                    </button>
                  )}
                </div>
                {upSourcePath && previewUrlForPath(upSourcePath) ? (
                  <div
                    className={cn(
                      'group relative aspect-video overflow-hidden rounded-2xl border bg-[var(--studio-surface-2)] dark:bg-black transition',
                      quickDropHover && draggingQuickItem
                        ? 'border-[var(--studio-accent)] ring-2 ring-blue-500/25'
                        : 'border-[var(--studio-border)]'
                    )}
                  >
                    {upSourceIsImage ? (
                      <StudioImage
                        src={thumbUrlForPath(upSourcePath, 480) || previewUrlForPath(upSourcePath)}
                        fallbackSrc={previewUrlForPath(upSourcePath)}
                        fallbackLabel="待超清图片加载失败"
                        alt="待超清图片"
                        draggable={false}
                        className="size-full object-contain"
                      />
                    ) : (
                      <video
                        key={upSourcePath}
                        src={previewUrlForPath(upSourcePath)}
                        muted
                        playsInline
                        loop
                        autoPlay
                        draggable={false}
                        onError={(e) => {
                          const v = e.currentTarget
                          if (v.src.includes('/media?') && !v.src.includes('compat=1')) {
                            v.src = `${v.src}&compat=1`
                          }
                        }}
                        className="size-full object-contain"
                      />
                    )}
                    <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/35 to-transparent px-3 py-2 text-xs font-medium text-white truncate">
                      {shortName(upSourcePath)}
                    </div>
                    <div className="absolute right-2 top-2 flex items-center gap-1.5">
                      <Button
                        size="xs"
                        variant="secondary"
                        onClick={() => openHistoryPicker('upscale')}
                      >
                        <IconHistory className="size-3.5" />
                        历史选择
                      </Button>
                      <Button
                        size="xs"
                        variant="secondary"
                        onClick={async () => {
                          const files = await telaApi.pickMediaFiles(
                            upMediaMode === 'image' ? 'image' : 'video',
                            false
                          )
                          if (files[0]) setUpSourcePath(await stagePickedMedia(files[0]))
                        }}
                      >
                        {upMediaMode === 'image' ? '更换图片' : '更换视频'}
                      </Button>
                      <button
                        type="button"
                        title="清除素材"
                        onClick={() => setUpSourcePath(null)}
                        className="flex size-7 items-center justify-center rounded-lg bg-black/65 text-white hover:bg-rose-600 cursor-pointer"
                      >
                        <IconX className="size-4" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        const files = await telaApi.pickMediaFiles(
                          upMediaMode === 'image' ? 'image' : 'video',
                          false
                        )
                        if (files[0]) setUpSourcePath(await stagePickedMedia(files[0]))
                      }}
                      className={cn(
                        'flex flex-col items-center justify-center gap-2.5 rounded-2xl border-2 border-dashed px-4 py-7 text-center transition cursor-pointer',
                        quickDropHover && draggingQuickItem
                          ? 'border-[var(--studio-accent)] bg-blue-500/10 ring-2 ring-blue-500/20'
                          : 'border-[var(--studio-border-strong)] bg-[var(--studio-surface-2)]/45 hover:border-[var(--studio-accent)]'
                      )}
                    >
                      <IconUpload className="size-8 text-[var(--studio-accent)]" />
                      <div className="max-w-full truncate text-sm font-semibold text-foreground">
                        {quickDropHover && draggingQuickItem
                          ? '松开载入此素材'
                          : upSourcePath
                            ? shortName(upSourcePath)
                            : upMediaMode === 'image'
                              ? '点击选择或拖入 PNG / JPG / WebP 图片'
                              : '点击选择或拖入 MP4 / MOV 视频'}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        支持本地上传或直接拖入下方「最近快速创作」作品
                      </div>
                    </button>
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => openHistoryPicker('upscale')}
                      className="w-full"
                    >
                      <IconHistory className="size-3.5 text-[var(--studio-accent)]" />
                      {upMediaMode === 'image'
                        ? '从历史上传 / 生成记录中选择图片'
                        : '从历史上传 / 生成记录中选择视频'}
                    </Button>
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold text-foreground">放大模型</span>
                  <button
                    type="button"
                    onClick={() => setHomeSection('models')}
                    className="text-xs text-[var(--studio-accent)] hover:underline cursor-pointer"
                  >
                    去模型中心下载更多
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      {
                        key: 'relayvsr' as const,
                        label: 'RelayVSR 2x',
                        desc: '极速 2 倍放大，低显存友好',
                        ready: hasRelayvsr,
                        show: true
                      },
                      {
                        key: 'relayvsr-x4' as const,
                        label: 'RelayVSR 4x',
                        desc: '1 步直出 4 倍高清画质',
                        ready: hasRelayvsrX4,
                        show: true
                      },
                      {
                        key: 'seedvr2' as const,
                        label: 'SeedVR2 3B',
                        desc: '自然纹理 · 支持 1.5x–4x',
                        ready: hasSeedvr23b,
                        show: true
                      },
                      {
                        key: 'seedvr2-7b' as const,
                        label: 'SeedVR2 7B',
                        desc: '旗舰锐化 · 支持 1.5x–4x',
                        ready: hasSeedvr27b,
                        show: true
                      },
                      {
                        key: 'taomate_refvsr' as const,
                        label: 'TaoMate-RefVSR',
                        desc: '提示词引导潜空间 2x 超清',
                        ready: hasTaomateRefvsr,
                        show: upMediaMode === 'video'
                      }
                    ] as const
                  )
                    .filter((opt) => opt.show)
                    .map((opt) => {
                      const blocked = Boolean(doctor) && !opt.ready
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() => {
                            if (doctor && !opt.ready) {
                              pushToast(
                                'info',
                                `未安装「${opt.label}」权重，请前往「模型中心 → 高清放大」一键下载`
                              )
                              return
                            }
                            setUpscaler(opt.key)
                          }}
                          className={cn(
                            'flex flex-col gap-1 rounded-xl border p-3 text-left transition',
                            opt.key === 'taomate_refvsr' && 'col-span-2',
                            blocked
                              ? 'cursor-not-allowed border-[var(--studio-border)] bg-[var(--studio-surface-2)]/30 opacity-55'
                              : upscaler === opt.key
                                ? 'cursor-pointer border-[var(--studio-accent)] bg-blue-500/8 ring-1 ring-blue-500/20'
                                : 'cursor-pointer border-[var(--studio-border)] bg-[var(--studio-surface-2)]/45 hover:border-[var(--studio-border-strong)]'
                          )}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[13.5px] font-semibold text-foreground">{opt.label}</span>
                            {doctor && (
                              <Badge variant={opt.ready ? 'success' : 'secondary'}>
                                {opt.ready ? '已就绪' : '未安装'}
                              </Badge>
                            )}
                          </div>
                          <span className="text-[11.5px] text-muted-foreground">{opt.desc}</span>
                        </button>
                      )
                    })}
                </div>

                {/* 精细化放大参数配置区（按当前所选引擎与图片/视频模式动态适配） */}
                <div className="mt-1 flex flex-col gap-3 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/35 p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-foreground">放大参数</span>
                    <button
                      type="button"
                      onClick={() => {
                        setUpScale(2)
                        setUpColorFix('lab')
                        setUpNoise(0)
                        setUpTile(0)
                        setUpTileOverlap(64)
                        setUpBatch(0)
                        setUpOverlap(0)
                        setUpDetail(0.5)
                        setUpInterval(0)
                        setUpDenoise(0.5)
                        setUpSteps(2)
                        setUpSeed('')
                      }}
                      className="text-[11.5px] text-muted-foreground hover:text-foreground cursor-pointer"
                    >
                      恢复默认
                    </button>
                  </div>

                  {isSeedvr2Selected && (
                    <>
                      {/* 放大倍率 */}
                      <div className="flex flex-col gap-1.5">
                        <span className="text-xs font-medium text-muted-foreground">放大倍率</span>
                        <div className="grid grid-cols-4 gap-1.5">
                          {[1.5, 2, 3, 4].map((s) => (
                            <button
                              key={s}
                              type="button"
                              onClick={() => setUpScale(s)}
                              className={cn(
                                'rounded-lg py-1.5 text-xs font-semibold tabular-nums transition cursor-pointer',
                                upScale === s
                                  ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]'
                                  : 'bg-[var(--studio-surface)] text-muted-foreground hover:text-foreground'
                              )}
                            >
                              {s}x
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* 色彩保真算法 */}
                      <div className="flex flex-col gap-1.5">
                        <span className="text-xs font-medium text-muted-foreground">色彩保真</span>
                        <div className="grid grid-cols-4 gap-1.5">
                          {(
                            [
                              { key: 'lab' as const, label: 'Lab' },
                              { key: 'wavelet' as const, label: '小波' },
                              { key: 'adain' as const, label: 'AdaIN' },
                              { key: 'off' as const, label: '关闭' }
                            ] as const
                          ).map((opt) => (
                            <button
                              key={opt.key}
                              type="button"
                              onClick={() => setUpColorFix(opt.key)}
                              className={cn(
                                'rounded-lg py-1.5 text-xs font-medium transition cursor-pointer',
                                upColorFix === opt.key
                                  ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]'
                                  : 'bg-[var(--studio-surface)] text-muted-foreground hover:text-foreground'
                              )}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* 纹理细节注入 */}
                      <div className="flex flex-col gap-1.5">
                        <div className="flex justify-between text-xs">
                          <span className="font-medium text-muted-foreground">纹理细节增强</span>
                          <span className="font-mono tabular-nums text-foreground">
                            {upNoise === 0 ? '关闭' : upNoise.toFixed(2)}
                          </span>
                        </div>
                        <Slider
                          min={0}
                          max={0.3}
                          step={0.02}
                          value={[upNoise]}
                          onValueChange={([v]) => setUpNoise(v)}
                        />
                      </div>

                      {/* 显存分块尺寸 */}
                      <div className="flex flex-col gap-1.5">
                        <span className="text-xs font-medium text-muted-foreground">分块显存保护</span>
                        <div className="grid grid-cols-4 gap-1.5">
                          {[
                            { val: 0, label: '自动' },
                            { val: 512, label: '512' },
                            { val: 768, label: '768' },
                            { val: 1024, label: '1024' }
                          ].map((opt) => (
                            <button
                              key={opt.val}
                              type="button"
                              onClick={() => setUpTile(opt.val)}
                              className={cn(
                                'rounded-lg py-1.5 text-xs font-medium tabular-nums transition cursor-pointer',
                                upTile === opt.val
                                  ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]'
                                  : 'bg-[var(--studio-surface)] text-muted-foreground hover:text-foreground'
                              )}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                        {upTile > 0 && (
                          <div className="mt-0.5 flex items-center justify-between gap-2 text-xs">
                            <span className="text-muted-foreground">分块重叠像素</span>
                            <div className="flex gap-1">
                              {[32, 64, 96].map((ov) => (
                                <button
                                  key={ov}
                                  type="button"
                                  onClick={() => setUpTileOverlap(ov)}
                                  className={cn(
                                    'rounded-md px-2 py-0.5 font-mono text-[11px] tabular-nums transition cursor-pointer',
                                    upTileOverlap === ov
                                      ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]'
                                      : 'bg-[var(--studio-surface)] text-muted-foreground hover:text-foreground'
                                  )}
                                >
                                  {ov}px
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>

                      {/* 视频专属：时序批帧与重叠 */}
                      {upMediaMode === 'video' && (
                        <div className="flex flex-col gap-2 border-t border-[var(--studio-border)]/70 pt-2.5">
                          <div className="flex flex-col gap-1.5">
                            <span className="text-xs font-medium text-muted-foreground">时序批帧数</span>
                            <div className="grid grid-cols-5 gap-1">
                              {[
                                { val: 0, label: '自动' },
                                { val: 5, label: '5帧' },
                                { val: 9, label: '9帧' },
                                { val: 13, label: '13帧' },
                                { val: 17, label: '17帧' }
                              ].map((opt) => (
                                <button
                                  key={opt.val}
                                  type="button"
                                  onClick={() => setUpBatch(opt.val)}
                                  className={cn(
                                    'rounded-lg py-1 text-[11.5px] font-medium tabular-nums transition cursor-pointer',
                                    upBatch === opt.val
                                      ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]'
                                      : 'bg-[var(--studio-surface)] text-muted-foreground hover:text-foreground'
                                  )}
                                >
                                  {opt.label}
                                </button>
                              ))}
                            </div>
                          </div>
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="text-muted-foreground">批次重叠帧</span>
                            <div className="flex gap-1">
                              {[
                                { val: 0, label: '自动' },
                                { val: 1, label: '1帧' },
                                { val: 2, label: '2帧' }
                              ].map((opt) => (
                                <button
                                  key={opt.val}
                                  type="button"
                                  onClick={() => setUpOverlap(opt.val)}
                                  className={cn(
                                    'rounded-md px-2.5 py-0.5 text-[11px] font-medium tabular-nums transition cursor-pointer',
                                    upOverlap === opt.val
                                      ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]'
                                      : 'bg-[var(--studio-surface)] text-muted-foreground hover:text-foreground'
                                  )}
                                >
                                  {opt.label}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>
                      )}
                    </>
                  )}

                  {isRelayvsrSelected && (
                    <>
                      <div className="flex flex-col gap-1.5">
                        <div className="flex justify-between text-xs">
                          <span className="font-medium text-muted-foreground">细节锐化强度</span>
                          <span className="font-mono tabular-nums text-foreground">
                            {upDetail.toFixed(2)}
                          </span>
                        </div>
                        <Slider
                          min={0}
                          max={1}
                          step={0.05}
                          value={[upDetail]}
                          onValueChange={([v]) => setUpDetail(v)}
                        />
                      </div>

                      {upMediaMode === 'video' && (
                        <div className="flex flex-col gap-1.5">
                          <span className="text-xs font-medium text-muted-foreground">关键帧刷新间隔</span>
                          <div className="grid grid-cols-4 gap-1.5">
                            {[
                              { val: 0, label: '自动' },
                              { val: 4, label: '4帧' },
                              { val: 8, label: '8帧' },
                              { val: 16, label: '16帧' }
                            ].map((opt) => (
                              <button
                                key={opt.val}
                                type="button"
                                onClick={() => setUpInterval(opt.val)}
                                className={cn(
                                  'rounded-lg py-1.5 text-xs font-medium tabular-nums transition cursor-pointer',
                                  upInterval === opt.val
                                    ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]'
                                    : 'bg-[var(--studio-surface)] text-muted-foreground hover:text-foreground'
                                )}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  )}

                  {upscaler === 'taomate_refvsr' && upMediaMode === 'video' && (
                    <>
                      <div className="flex flex-col gap-1.5">
                        <span className="text-xs font-medium text-muted-foreground">引导精修描述（选填）</span>
                        <Textarea
                          resizable
                          defaultHeight={76}
                          minHeight={56}
                          maxHeight={240}
                          value={upPrompt}
                          onChange={(e) => setUpPrompt(e.target.value)}
                          placeholder="留空自动强化清晰度，也可指定补充纹理，例如：清晰发丝、电影胶片质感"
                          className="text-xs"
                        />
                      </div>
                      <div className="flex flex-col gap-1.5">
                        <span className="text-xs font-medium text-muted-foreground">精修步数</span>
                        <div className="grid grid-cols-2 gap-1.5">
                          {(
                            [
                              { val: 1 as const, label: '1 步极速' },
                              { val: 2 as const, label: '2 步精细' }
                            ] as const
                          ).map((opt) => (
                            <button
                              key={opt.val}
                              type="button"
                              onClick={() => setUpSteps(opt.val)}
                              className={cn(
                                'rounded-lg py-1.5 text-xs font-semibold transition cursor-pointer',
                                upSteps === opt.val
                                  ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]'
                                  : 'bg-[var(--studio-surface)] text-muted-foreground hover:text-foreground'
                              )}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="flex flex-col gap-1.5">
                        <div className="flex justify-between text-xs">
                          <span className="font-medium text-muted-foreground">精修重绘幅度</span>
                          <span className="font-mono tabular-nums text-foreground">
                            {upDenoise.toFixed(2)}
                          </span>
                        </div>
                        <Slider
                          min={0.2}
                          max={0.8}
                          step={0.05}
                          value={[upDenoise]}
                          onValueChange={([v]) => setUpDenoise(v)}
                        />
                      </div>
                    </>
                  )}

                  {/* 随机种子 */}
                  <div className="flex items-center justify-between gap-3 border-t border-[var(--studio-border)]/70 pt-2.5 text-xs">
                    <span className="shrink-0 font-medium text-muted-foreground">随机种子</span>
                    <Input
                      type="number"
                      min={1}
                      value={upSeed}
                      onChange={(e) => setUpSeed(e.target.value)}
                      placeholder="留空每次随机"
                      className="h-7.5 w-36 text-right font-mono text-xs tabular-nums"
                    />
                  </div>
                </div>

                {doctor && !anyUpscalerReady && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/8 px-3.5 py-2.5 text-xs text-amber-700 dark:text-amber-300">
                    <span>尚未安装超分模型，请前往模型中心按需下载</span>
                    <Button size="xs" variant="secondary" onClick={() => setHomeSection('models')}>
                      前往模型中心
                    </Button>
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* 底部主操作栏 */}
        <div className="shrink-0 border-t border-[var(--studio-border)] p-4">
          {isLiveRunning ? (
            <div className="flex items-center gap-2">
              <Button size="lg" variant="secondary" disabled className="flex-1">
                <IconLoader2 className="size-5 animate-spin text-[var(--studio-accent)]" />
                {activeLiveJob ? activeLiveJob.phaseLabel : '推理生成中…'}
              </Button>
              <Button size="lg" variant="destructive" onClick={() => void cancelRender()}>
                <IconPlayerStop className="size-5" />
                停止
              </Button>
            </div>
          ) : (
            <Button
              size="lg"
              className="w-full h-11 text-[15px]"
              onClick={() => {
                if (tab === 'video') void handleRunVideo()
                else if (tab === 'image') void handleRunImage()
                else void handleRunUpscale()
              }}
            >
              {tab === 'video' ? (
                <>
                  <IconBolt className="size-5" />
                  立即生成视频
                </>
              ) : tab === 'image' ? (
                <>
                  <IconWand className="size-5" />
                  {imgMode === 'edit' ? '开始图片编辑' : '立即生成图片'}
                </>
              ) : (
                <>
                  <IconSparkles className="size-5" />
                  {upscaler === 'taomate_refvsr'
                    ? '开始 RefVSR 引导超清'
                    : `开始 ${
                        upscaler === 'relayvsr-x4'
                          ? '4x'
                          : isSeedvr2Selected
                            ? `${upScale}x`
                            : '2x'
                      } ${upMediaMode === 'image' ? '图片超清' : '视频超清'}`}
                </>
              )}
            </Button>
          )}
        </div>
      </aside>

      {/* 右侧成果审片舞台 + 历史条 */}
      <section className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* 顶栏操作 */}
        <div className="flex h-13 shrink-0 items-center justify-between gap-3 border-b border-[var(--studio-border)] bg-[var(--studio-surface)] px-5">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="truncate text-[15px] font-semibold text-foreground">
              {selectedItem ? selectedItem.prompt : '成果预览舞台'}
            </span>
            {selectedItem?.width && selectedItem.height && (
              <Badge variant="secondary" className="font-mono tabular-nums">
                {selectedItem.width}×{selectedItem.height}
              </Badge>
            )}
            {selectedItem?.wallMs && (
              <Badge variant="success" className="font-mono tabular-nums">
                {(selectedItem.wallMs / 1000).toFixed(1)}s
              </Badge>
            )}
          </div>

          {selectedItem && (
            <div className="flex items-center gap-2 shrink-0">
              <Button
                variant="secondary"
                size="sm"
                title="查看完整生成参数并支持一键复用"
                onClick={() => void openQuickItemDetail(selectedItem)}
              >
                <IconInfoCircle className="size-4" />
                参数详情
              </Button>
              {selectedItem.sourceRelPath && (
                <Button
                  variant={compareOn ? 'accent' : 'secondary'}
                  size="sm"
                  onClick={() => setCompareOn((v) => !v)}
                >
                  <IconColumns className="size-4" />
                  对比预览
                </Button>
              )}
              {selectedIsImage && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="secondary" size="sm" disabled={isLiveRunning} className="gap-1.5">
                      <IconLayersIntersect className="size-4 text-emerald-500" />
                      二次采样
                      <IconChevronDown className="size-3.5 opacity-70" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-64">
                    <DropdownMenuLabel>对当前图片做二次采样细化</DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    {[
                      {
                        key: '1x',
                        label: '原尺寸细节精修 (1x)',
                        desc: '保留构图，增强皮肤纹理与光影细节',
                        scale: 1.0,
                        denoise: 0.35
                      },
                      {
                        key: '1.5x',
                        label: '1.5x 潜空间细化',
                        desc: '1.5 倍分辨率并重绘精细材质',
                        scale: 1.5,
                        denoise: 0.38
                      },
                      {
                        key: '2x',
                        label: '2x 高清二次采样',
                        desc: '2 倍高清重建，特写细节更锐利',
                        scale: 2.0,
                        denoise: 0.42
                      }
                    ].map((opt) => (
                      <DropdownMenuItem
                        key={opt.key}
                        onSelect={() => void handleRunImageRefine(selectedItem, opt.scale, opt.denoise)}
                        className="flex flex-col items-start gap-0.5 py-2"
                      >
                        <span className="font-medium text-foreground">{opt.label}</span>
                        <span className="text-[11px] text-muted-foreground">{opt.desc}</span>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="secondary" size="sm" disabled={isLiveRunning} className="gap-1.5">
                    <IconSparkles className="size-4 text-[var(--studio-accent)]" />
                    超清放大
                    <IconChevronDown className="size-3.5 opacity-70" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-68">
                  <DropdownMenuLabel>
                    {selectedIsImage ? '选择图片超清模型' : '选择视频超清模型'}
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {(
                    [
                      {
                        key: 'relayvsr' as const,
                        label: 'RelayVSR 2x',
                        desc: '极速 2 倍放大，低显存友好',
                        ready: hasRelayvsr,
                        show: true
                      },
                      {
                        key: 'relayvsr-x4' as const,
                        label: 'RelayVSR 4x',
                        desc: '1 步直出 4 倍高清画质',
                        ready: hasRelayvsrX4,
                        show: true
                      },
                      {
                        key: 'seedvr2' as const,
                        label: 'SeedVR2 3B',
                        desc: '质感超分，纹理自然',
                        ready: hasSeedvr23b,
                        show: true
                      },
                      {
                        key: 'seedvr2-7b' as const,
                        label: 'SeedVR2 7B',
                        desc: '旗舰锐化，特写细节拉满',
                        ready: hasSeedvr27b,
                        show: true
                      },
                      {
                        key: 'taomate_refvsr' as const,
                        label: 'TaoMate-RefVSR',
                        desc: '潜空间 2x 引导超清（仅视频）',
                        ready: hasTaomateRefvsr,
                        show: !selectedIsImage
                      }
                    ] as const
                  )
                    .filter((opt) => opt.show)
                    .map((opt) => {
                      const targetPath =
                        selectedItem.kind === 'upscale' && selectedItem.sourceRelPath
                          ? selectedItem.sourceRelPath
                          : selectedItem.relPath
                      return (
                        <DropdownMenuItem
                          key={opt.key}
                          onSelect={() => {
                            if (doctor && !opt.ready) {
                              pushToast(
                                'info',
                                `未安装「${opt.label}」权重，请前往「模型中心 → 高清放大」下载`
                              )
                              return
                            }
                            void handleRunUpscale(targetPath, false, opt.key)
                          }}
                          className={cn(
                            'flex items-center justify-between gap-2 py-2',
                            doctor && !opt.ready && 'opacity-55'
                          )}
                        >
                          <div className="flex min-w-0 flex-col">
                            <span className="font-medium text-foreground">{opt.label}</span>
                            <span className="truncate text-[11px] text-muted-foreground">
                              {opt.desc}
                            </span>
                          </div>
                          {doctor && (
                            <Badge
                              variant={opt.ready ? 'success' : 'secondary'}
                              className="shrink-0 text-[10.5px]"
                            >
                              {opt.ready ? '已就绪' : '未安装'}
                            </Badge>
                          )}
                        </DropdownMenuItem>
                      )
                    })}
                </DropdownMenuContent>
              </DropdownMenu>
              <Button
                variant="default"
                size="sm"
                onClick={() => void promoteQuickItemToProject(selectedItem.id)}
              >
                <IconArrowUpRight className="size-4" />
                转入导演台精剪
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                title={isDesktop ? '在文件夹中定位' : '下载此作品'}
                onClick={() => void telaApi.revealProjectFile(selectedItem.relPath).catch(() => {})}
              >
                {isDesktop ? <IconFolderOpen className="size-4.5" /> : <IconDownload className="size-4.5" />}
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                title="删除此作品"
                onClick={() => void handleDelete(selectedItem.id)}
              >
                <IconTrash className="size-4.5 text-muted-foreground hover:text-rose-500" />
              </Button>
            </div>
          )}
        </div>

        {/* 主预览区（直角广播审片画框，无圆角裁切） */}
        <div className="studio-stage-bg relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4">
          {isLiveRunning && activeLiveJob?.previewUrl ? (
            <div className="flex flex-col items-center gap-4">
              <div className="max-h-[calc(100vh-310px)] max-w-full overflow-hidden border border-[var(--studio-border-strong)] shadow-2xl">
                <StudioImage
                  src={activeLiveJob.previewUrl}
                  fallbackLabel="实时预览刷新中"
                  allowRetry={false}
                  alt="实时预览"
                  draggable={false}
                  className="max-h-[calc(100vh-310px)] max-w-full object-contain"
                />
              </div>
              <div className="flex w-80 flex-col gap-1.5 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface)]/95 p-3 shadow-lg">
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span>{activeLiveJob.phaseLabel}</span>
                  <span className="font-mono text-[var(--studio-accent)]">{activeLiveJob.progress}%</span>
                </div>
                <Progress value={Math.max(4, activeLiveJob.progress)} />
              </div>
            </div>
          ) : isLiveRunning ? (
            <div className="flex w-88 flex-col items-center gap-3.5 rounded-2xl border border-[var(--studio-border)] bg-[var(--studio-surface)]/95 p-6 shadow-xl">
              <IconLoader2 className="size-9 animate-spin text-[var(--studio-accent)]" />
              <div className="text-sm font-semibold text-foreground">
                {activeLiveJob?.phaseLabel || '正在准备本地推理引擎…'}
              </div>
              <Progress value={Math.max(8, activeLiveJob?.progress || 8)} className="w-full" />
              <div className="text-xs text-muted-foreground tabular-nums">
                {activeLiveJob?.progress ? `${activeLiveJob.progress}%` : 'GPU 计算中，请稍候'}
              </div>
            </div>
          ) : selectedItem ? (
            compareOn && selectedItem.sourceRelPath ? (
              <BeforeAfterSlider
                kind={selectedIsImage ? 'image' : 'video'}
                leftUrl={
                  selectedIsImage
                    ? buildMediaUrl(selectedItem.sourceRelPath)
                    : buildVideoPreviewUrl(selectedItem.sourceRelPath)
                }
                rightUrl={
                  selectedIsImage
                    ? buildMediaUrl(selectedItem.relPath)
                    : buildVideoPreviewUrl(
                        selectedItem.relPath,
                        selectedItem.width,
                        selectedItem.height
                      )
                }
                leftLabel={
                  selectedIsImage
                    ? selectedItem.preset?.startsWith('refine:') || selectedItem.preset === 'generate'
                      ? '一轮原图'
                      : '处理前原图'
                    : '处理前原片'
                }
                rightLabel={
                  selectedItem.kind === 'upscale'
                    ? selectedItem.preset?.includes('taomate')
                      ? 'RefVSR 超清结果'
                      : selectedItem.preset?.includes('x4')
                        ? '4x 超清结果'
                        : selectedItem.preset?.includes('x3')
                          ? '3x 超清结果'
                          : selectedItem.preset?.includes('x1.5')
                            ? '1.5x 超清结果'
                            : '2x 超清结果'
                    : selectedItem.preset?.startsWith('refine:') || selectedItem.preset === 'generate'
                      ? '二次采样结果'
                      : '编辑结果'
                }
                muted={false}
              />
            ) : selectedIsImage ? (
              <MediaZoomViewer
                kind="image"
                src={buildMediaUrl(selectedItem.relPath)}
                alt={selectedItem.prompt}
                onOpenLightbox={() =>
                  openMediaLightbox({
                    id: selectedItem.id,
                    url: buildMediaUrl(selectedItem.relPath),
                    kind: 'image',
                    title: selectedItem.prompt,
                    badge:
                      selectedItem.width && selectedItem.height
                        ? `${selectedItem.width}×${selectedItem.height}`
                        : '图片'
                  })
                }
              />
            ) : (
              <MediaZoomViewer
                key={selectedItem.relPath}
                kind="video"
                src={buildVideoPreviewUrl(
                  selectedItem.relPath,
                  selectedItem.width,
                  selectedItem.height
                )}
                alt={selectedItem.prompt}
                compatHint={
                  needsBrowserCompatVideo(selectedItem.width, selectedItem.height)
                    ? `兼容预览 · 下载为原画 ${selectedItem.width}×${selectedItem.height}`
                    : null
                }
              />
            )
          ) : (
            <div className="flex flex-col items-center gap-3 text-center">
              <div className="flex size-16 items-center justify-center rounded-2xl border border-[var(--studio-border)] bg-[var(--studio-surface)] text-muted-foreground">
                <IconBolt className="size-8" />
              </div>
              <div className="text-base font-semibold text-foreground">一屏零门槛快速出片</div>
              <div className="text-sm text-muted-foreground max-w-sm">
                输入描述即可生成视频、图片或视频超清放大，满意后可一键转入导演台继续剪辑
              </div>
            </div>
          )}
        </div>

        {/* 底部历史作品带（仅横向滚动 + 支持下拉收起 / 上拉展开） */}
        <div
          ref={recentDrawerRef}
          style={{
            height: `${
              recentDragHeight ??
              (recentCollapsed ? RECENT_DRAWER_COLLAPSED_H : RECENT_DRAWER_EXPANDED_H)
            }px`
          }}
          className={cn(
            'relative flex shrink-0 flex-col overflow-hidden border-t border-[var(--studio-border)] bg-[var(--studio-surface)]',
            recentDragHeight === null && 'transition-[height] duration-200 ease-out'
          )}
        >
          {/* 顶部拖拽把手与标题栏（下拉收起 / 上拉展开 / 点击切换） */}
          <div
            onPointerDown={startRecentDrawerDrag}
            title={recentCollapsed ? '上拉或点击展开最近创作' : '下拉或点击收起最近创作'}
            className="group relative flex h-[39px] shrink-0 cursor-ns-resize select-none items-center justify-between gap-2 px-4 text-xs font-semibold text-muted-foreground hover:bg-[var(--studio-surface-2)]/55"
          >
            <span className="pointer-events-none absolute left-1/2 top-1.5 h-1 w-9 -translate-x-1/2 rounded-full bg-[var(--studio-border-strong)] transition-colors group-hover:bg-[var(--studio-accent)]/70" />
            <div className="flex min-w-0 items-center gap-2">
              <span className="text-foreground">最近快速创作</span>
              <span className="font-mono tabular-nums text-muted-foreground">({history.length})</span>
            </div>
            <button
              type="button"
              onClick={() => setRecentCollapsed((v) => !v)}
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground transition hover:bg-[var(--studio-surface-2)] hover:text-foreground cursor-pointer"
            >
              {recentCollapsed ? (
                <>
                  <IconChevronUp className="size-3.5" />
                  展开
                </>
              ) : (
                <>
                  <IconChevronDown className="size-3.5" />
                  收起
                </>
              )}
            </button>
          </div>

          {/* 严格仅横向滚动的单行作品带（固定 120px 内部空间，彻底消除纵向滚动条与裁切） */}
          {history.length === 0 ? (
            <div className="mx-4 mb-3 flex h-[104px] shrink-0 items-center justify-center rounded-xl border border-dashed border-[var(--studio-border)] text-xs text-muted-foreground">
              暂无历史作品
            </div>
          ) : (
            <div
              ref={setRecentStripEl}
              className="flex h-[120px] shrink-0 flex-nowrap items-center gap-2.5 overflow-x-auto overflow-y-hidden px-4 pt-1 pb-2.5"
            >
              {visibleRecentHistory.map((item) => {
                const active = item.id === selectedItem?.id
                const itemIsImg = item.kind === 'image' || isImagePath(item.relPath)
                const thumb = buildThumbUrl(item.relPath, item.thumbRelPath, 320)
                const origFallback = itemIsImg ? buildMediaUrl(item.relPath) : null
                return (
                  <div
                    key={item.id}
                    role="button"
                    tabIndex={0}
                    draggable
                    title="点击切换预览；点击右上角「查看详情」查看参数，或拖入左侧创作区使用"
                    onDragStart={(e) => {
                      draggingQuickItemRef.current = item
                      setDraggingQuickItem(item)
                      e.dataTransfer.effectAllowed = 'copy'
                      e.dataTransfer.setData(
                        QUICK_ITEM_MIME,
                        JSON.stringify({
                          id: item.id,
                          kind: item.kind,
                          relPath: item.relPath,
                          prompt: item.prompt
                        })
                      )
                    }}
                    onDragEnd={() => {
                      draggingQuickItemRef.current = null
                      setDraggingQuickItem(null)
                      setQuickDropHover(false)
                    }}
                    onClick={() => setSelectedId(item.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        setSelectedId(item.id)
                      }
                    }}
                    className={cn(
                      'group relative flex h-[88px] w-[152px] shrink-0 overflow-hidden rounded-xl border-2 bg-[var(--studio-surface-2)] text-left transition cursor-pointer',
                      active
                        ? 'border-[var(--studio-accent)] shadow-md'
                        : 'border-transparent opacity-85 hover:opacity-100'
                    )}
                  >
                    {thumb ? (
                      <StudioImage
                        src={thumb}
                        fallbackSrc={origFallback}
                        compact
                        loading="lazy"
                        decoding="async"
                        alt=""
                        draggable={false}
                        className="pointer-events-none size-full object-cover"
                      />
                    ) : (
                      <div className="pointer-events-none flex size-full items-center justify-center text-muted-foreground">
                        <IconMovie className="size-6" />
                      </div>
                    )}
                    <span className="pointer-events-none absolute left-1.5 top-1.5 rounded bg-black/75 px-1.5 py-0.5 text-[11px] font-semibold text-white">
                      {item.kind === 'image'
                        ? '图片'
                        : item.kind === 'upscale'
                          ? item.preset?.includes('x4')
                            ? '4x超清'
                            : item.preset?.includes('x3')
                              ? '3x超清'
                              : item.preset?.includes('x1.5')
                                ? '1.5x超清'
                                : '超清'
                          : '视频'}
                    </span>
                    <button
                      type="button"
                      title="查看生成参数详情"
                      onClick={(e) => {
                        e.stopPropagation()
                        setSelectedId(item.id)
                        void openQuickItemDetail(item)
                      }}
                      className={cn(
                        'absolute right-1.5 top-1.5 inline-flex items-center gap-0.5 rounded-md bg-black/75 px-1.5 py-0.5 text-[10.5px] font-medium text-white backdrop-blur-xs transition hover:bg-[var(--studio-accent)] cursor-pointer',
                        active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
                      )}
                    >
                      <IconInfoCircle className="size-3" />
                      <span>查看详情</span>
                    </button>
                    <span className="pointer-events-none absolute bottom-1 right-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10.5px] text-white/85">
                      {formatRelativeTime(item.createdAt)}
                    </span>
                  </div>
                )
              })}
              {remainingRecentCount > 0 && (
                <button
                  type="button"
                  onClick={() => setVisibleRecentCount((c) => c + RECENT_PAGE_SIZE)}
                  className="flex h-[88px] w-[112px] shrink-0 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-[var(--studio-border-strong)] bg-[var(--studio-surface-2)]/55 text-xs font-medium text-muted-foreground transition hover:border-[var(--studio-accent)] hover:text-foreground cursor-pointer"
                >
                  <IconPlus className="size-4 text-[var(--studio-accent)]" />
                  <span>加载更多</span>
                  <span className="font-mono text-[10.5px] tabular-nums opacity-80">
                    +{remainingRecentCount}
                  </span>
                </button>
              )}
            </div>
          )}
        </div>
      </section>

      {/* 生成参数详情弹窗（点击底部最近创作或顶栏「参数详情」弹出，与历史列表完全一致） */}
      <GenerationDetailModal
        record={detailRecord}
        open={Boolean(detailRecord)}
        onClose={() => setDetailRecord(null)}
        onPromoteToProject={(qid) => void promoteQuickItemToProject(qid)}
        onDeleteCustom={async (rec) => {
          if (rec.quickItemId) {
            await handleDelete(rec.quickItemId)
          }
          if (!rec.id.startsWith('quick_fallback_')) {
            await telaApi.deleteGenerationRecord(rec.id, false).catch(() => {})
          }
        }}
      />

      {/* 通用历史素材选择器（支持从历史上传 / 生成历史复用） */}
      {historyPicker && (
        <HistoryAssetPickerModal
          open={Boolean(historyPicker)}
          onClose={() => setHistoryPicker(null)}
          allowedTypes={historyPicker.allowedTypes}
          defaultType={historyPicker.defaultType}
          multiple={historyPicker.multiple}
          maxSelect={historyPicker.maxSelect}
          title={historyPicker.title}
          onConfirm={handleHistoryPicked}
        />
      )}
    </div>
  )
}
