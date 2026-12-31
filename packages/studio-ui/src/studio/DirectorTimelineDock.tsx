import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  IconAdjustmentsHorizontal,
  IconArrowLeft,
  IconArrowRight,
  IconArrowsMaximize,
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
  IconCopy,
  IconCut,
  IconDots,
  IconDownload,
  IconFileText,
  IconFolderPlus,
  IconHeadphones,
  IconKeyboard,
  IconLayout,
  IconLayoutGrid,
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarLeftExpand,
  IconLink,
  IconLoader2,
  IconLock,
  IconLockOpen,
  IconMaximize,
  IconMicrophone,
  IconMinimize,
  IconMovie,
  IconMusic,
  IconPlayerPause,
  IconPlayerPlay,
  IconPlayerSkipBack,
  IconPlayerSkipForward,
  IconPlus,
  IconRefresh,
  IconRepeat,
  IconScissors,
  IconSparkles,
  IconStarFilled,
  IconTimeline,
  IconTrash,
  IconVolume,
  IconVolumeOff,
  IconWaveSine,
  IconZoomIn,
  IconZoomOut
} from '@tabler/icons-react'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Checkbox } from '../ui/primitives'
import { Slider } from '../ui/controls'
import { Popover, PopoverContent, PopoverTrigger, Tooltip, TooltipContent, TooltipTrigger } from '../ui/popover'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '../ui/menus'
import { TimelineRulerCanvas, type TimelineRulerHandle } from './TimelineRulerCanvas'
import { TimelineScriptDialog } from './TimelineScriptDialog'
import { AudioClipCard } from './AudioClipCard'
import { useTimelineNavigation } from './useTimelineNavigation'
import type { PlayheadBus } from './playheadBus'
import { snapMinimaxFrames } from '../lib/directorShared'
import type { SharedAudioClip, SharedAudioTrack, SharedAudioTrackRole } from '../types/shared'
import { cn } from '../lib/utils'

export interface SharedTimelineShot {
  id: string
  title: string
  prompt: string
  durationSec: number
  modeLabel: string
  thumbUrl: string
  selectedForRun: boolean
  hasTake: boolean
  takesCount: number
  takeStage?: 'draft' | 'final' | string
  starred?: boolean
  hasActiveLora?: boolean
  sourceRangeLabel?: string | null
  isMutedAudio: boolean
  continuityFromPrev: boolean
  continuityOverlap: number
  isRunning: boolean
  runningProgress?: number
  runningLabel?: string
  /** 该片段正在加载媒体/缓冲（如缩略图外叠加的播放器视频缓冲态） */
  isMediaLoading?: boolean
  /** 是否允许在时间轴右边缘直接拖拽改时长（未出片默认允许，已出片默认锁定实际成片长度） */
  durationResizable?: boolean
  /** 已出片镜头的原视频完整时长（用于首尾非破坏性裁剪边界，绝不超过原视频） */
  sourceDurationSec?: number
  /** 已出片镜头开头裁掉的秒数 */
  trimStartSec?: number
  /** 已出片镜头结尾裁掉的秒数 */
  trimEndSec?: number
  canDownloadTake?: boolean
}

export interface SharedTimelinePlayback {
  mode: 'program' | 'compare' | 'source'
  playScope: 'movie' | 'shot'
  isPlaying: boolean
  loopEnabled: boolean
  muted: boolean
  volume: number
  playbackRate: number
  isFullscreen: boolean
  totalSec: number
  /** 当未传入 playheadBus 时作为静态回退时间码使用 */
  currentSec?: number
  globalMovieSec?: number
  sourceSec?: number
}

export interface SharedLibraryAudioItem {
  id: string
  name: string
  relPath: string
}

export interface SharedDirectorTimelineDockProps {
  height: number
  fps: number
  shots: SharedTimelineShot[]
  activeShotId: string | null
  anyRunning: boolean
  playback: SharedTimelinePlayback
  /** 高频零重渲染播放头总线（推荐传入；缺省时回退使用 playback.*Sec） */
  playheadBus?: PlayheadBus
  /** 是否允许分镜衔接续拍 */
  canUseContinuity?: boolean
  /** 正在执行分镜分割 */
  splitting?: boolean
  /** 是否在分镜卡片左上角显示挑镜勾选框（默认 true） */
  showRunSelectCheckboxes?: boolean
  /** 是否在工具栏提供「挑镜」切换开关 */
  runSelectToggleable?: boolean
  runSelectEnabled?: boolean
  onToggleRunSelect?: (enabled: boolean) => void
  onSelectAllForRun?: (checked: boolean) => void
  /** 可选受控缩放比例 */
  controlledPxPerSec?: number
  onPxPerSecChange?: (pps: number) => void
  minPps?: number
  maxPps?: number
  /** 是否启用 NLE 常规快捷键（默认 true） */
  shortcutsEnabled?: boolean
  /** 弹窗/灯箱打开时暂停快捷键 */
  modalOpen?: boolean
  onScriptModalOpenChange?: (open: boolean) => void

  // === 播放与定位回调 ===
  onSeekGlobal: (sec: number, scrubbing?: boolean) => void
  onScrubEnd?: () => void
  onTogglePlay: () => void
  onStepFrame: (delta: number) => void
  onJumpShot: (delta: number) => void
  onCycleSpeed: () => void
  onToggleLoop: () => void
  onToggleMute: () => void
  onSetVolume: (vol: number) => void
  onSetPlayScope?: (scope: 'movie' | 'shot') => void
  onToggleFullscreen: () => void

  // === 视频分镜轨道回调 ===
  onSelectShot: (shotId: string) => void
  onJumpAndPlayShot?: (shotId: string) => void
  onAddShot: () => void
  onInsertShotAt?: (index: number) => void
  onDuplicateShot: (shotId: string, index: number) => void
  onDeleteShot: (shotId: string) => void
  onSplitShot: (shotId?: string, playheadSec?: number) => void
  onReorderShots: (fromIndex: number, toIndex: number) => void
  onResizeShotDuration: (shotId: string, nextDurationSec: number) => void
  onTrimShot?: (shotId: string, trimStartSec: number, trimEndSec: number) => void
  getMaxShotDuration?: (shotId: string) => number
  onToggleShotRunSelect: (shotId: string, checked: boolean) => void
  onRunSingleShot: (shotId: string) => void
  onToggleShotContinuity?: (shotId: string, enabled: boolean) => void
  onChangeShotContinuityOverlap?: (shotId: string, overlapFrames: number) => void
  onToggleShotMute?: (shotId: string) => void
  onCopyShotPrompt?: (shotId: string) => void
  onCopyFullScript?: () => void
  onDownloadShotTake?: (shotId: string) => void
  onSubmitBatchScript: (scriptText: string) => void
  onResetLayout?: () => void
  onDropExternalFiles?: (files: File[]) => void

  // === V1 主画面音频控制（多轨模式可选） ===
  videoTrackMuted?: boolean
  videoTrackVolume?: number
  onToggleVideoTrackMute?: () => void
  onChangeVideoTrackVolume?: (vol: number) => void

  // === A1..An 独立多轨音频（传入 onAddAudioTrack 时开启完整多轨混音区） ===
  audioTracks?: SharedAudioTrack[]
  libraryAudios?: SharedLibraryAudioItem[]
  audioDragMime?: string
  /** 可选：将音频相对路径转为可读取 URL（用于高清 Web Audio 波形解码） */
  resolveAudioUrl?: (relPath: string) => string
  onAddAudioTrack?: (role: SharedAudioTrackRole) => void
  onUpdateAudioTrack?: (trackId: string, patch: Partial<SharedAudioTrack>) => void
  onDeleteAudioTrack?: (trackId: string) => void
  onImportAudioFilesToTrack?: (trackId?: string, insertAtSec?: number) => void
  onPlaceLibraryAudioToTrack?: (trackId: string, relPath: string, name: string, atSec: number) => void
  onPatchAudioClip?: (trackId: string, clipId: string, patch: Partial<SharedAudioClip>) => void
  onMoveAudioClip?: (fromTrackId: string, toTrackId: string, clipId: string, nextStartSec: number) => void
  onSplitAudioClipAtPlayhead?: (trackId: string, clipId: string, playheadSec: number) => void
  onDuplicateAudioClip?: (trackId: string, clip: SharedAudioClip) => void
  onDeleteAudioClip?: (trackId: string, clip: SharedAudioClip) => void
  onRevealAudioFile?: (relPath: string) => void
}

const DEFAULT_MIN_PPS = 12
const DEFAULT_MAX_PPS = 480
const DEFAULT_PPS = 56
const EXPANDED_HEADER_W = 140
const SNAP_THRESHOLD_PX = 9

function formatTimecode(sec: number, fps = 24): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0)
  const mins = Math.floor(safe / 60)
  const rem = safe - mins * 60
  const whole = Math.floor(rem)
  const frames = Math.min(Math.max(0, fps - 1), Math.floor((rem - whole) * fps))
  return `${String(mins).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${String(frames).padStart(2, '0')}`
}

function getRoleBadgeStyle(role: SharedAudioTrackRole) {
  if (role === 'voice') {
    return {
      pill: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
      icon: <IconMicrophone className="size-3.5 shrink-0" />
    }
  }
  if (role === 'bgm') {
    return {
      pill: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
      icon: <IconMusic className="size-3.5 shrink-0" />
    }
  }
  return {
    pill: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
    icon: <IconWaveSine className="size-3.5 shrink-0" />
  }
}

function isEditableOrPopupTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) {
    return true
  }
  if (target.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) {
    return true
  }
  return false
}

const SHORTCUT_ITEMS: Array<{ keys: string; desc: string }> = [
  { keys: 'Space / K', desc: '播放 / 暂停' },
  { keys: 'Ctrl+B / B / C / S', desc: '在播放头处分割片段' },
  { keys: 'Delete / Backspace', desc: '删除选中音频或当前分镜' },
  { keys: 'Ctrl+D', desc: '复制选中音频或当前分镜' },
  { keys: '← / →', desc: '逐帧后退 / 前进' },
  { keys: 'Shift+← / → 或 [ / ]', desc: '切换上一镜 / 下一镜' },
  { keys: 'Alt+← / →', desc: '左移 / 右移当前分镜顺序' },
  { keys: 'Home / End', desc: '跳转到片头 / 片尾' },
  { keys: '+ / - / 0', desc: '放大 / 缩小 / 适配全片' },
  { keys: 'Ctrl+滚轮 / Shift+滚轮', desc: '锚点缩放 / 横向平滑滚动' },
  { keys: 'M / F / L', desc: '静音 / 全屏审片 / 循环播放' }
]

const TimelineClipThumb: React.FC<{
  src: string
  alt: string
  loadedOpacityClass?: string
  mediaLoading?: boolean
  suppressSpinner?: boolean
}> = ({
  src,
  alt,
  loadedOpacityClass = 'opacity-88',
  mediaLoading = false,
  suppressSpinner = false
}) => {
  const imgRef = useRef<HTMLImageElement | null>(null)
  const [imgLoading, setImgLoading] = useState(Boolean(src))
  const [imgError, setImgError] = useState(false)

  useLayoutEffect(() => {
    setImgError(false)
    if (!src) {
      setImgLoading(false)
      return
    }
    const el = imgRef.current
    if (el && el.complete && el.naturalWidth > 0) {
      setImgLoading(false)
    } else {
      setImgLoading(true)
    }
  }, [src])

  const showSpinner = !suppressSpinner && (imgLoading || mediaLoading)

  return (
    <>
      {src && !imgError && (
        <img
          key={src}
          ref={imgRef}
          src={src}
          alt={alt}
          draggable={false}
          loading="lazy"
          decoding="async"
          onDragStart={(e) => e.preventDefault()}
          onLoad={() => {
            setImgLoading(false)
            setImgError(false)
          }}
          onError={() => {
            setImgLoading(false)
            setImgError(true)
          }}
          className={cn(
            'pointer-events-none select-none absolute inset-0 size-full object-cover transition-opacity duration-200',
            imgLoading ? 'opacity-0' : loadedOpacityClass
          )}
        />
      )}
      {showSpinner && (
        <div
          data-clip-loading="true"
          className="pointer-events-none absolute inset-0 z-15 flex items-center justify-center bg-black/28"
        >
          <span className="flex size-7 items-center justify-center rounded-full border border-white/15 bg-black/62 text-white shadow backdrop-blur-xs">
            <IconLoader2 className="size-4 animate-spin" />
          </span>
        </div>
      )}
    </>
  )
}

/**
 * 跨客户端（TELA Studio）与 WebUI（PixLab Studio）统一共享的专业多轨 NLE 时间轴组件：
 * - 唯一统一 DOM 播放头 + Canvas 高清自适应标尺（同一像素公式 Math.floor(headerW + sec * pps) + 0.5，物理零错位）
 * - 支持 PlayheadBus 零 React 重渲染 60/120fps 驱动与静态 props 自动兼容
 * - 可滚动/可折叠左侧轨道头（140px <-> 0px）、112px 主画面轨、无限扩展 50px 独立多轨音频、故事板切换
 * - 内置专业剪辑常规快捷键（删除、分割、复制、逐帧、跳镜、换序、缩放、静音、全屏）
 */
export const SharedDirectorTimelineDock: React.FC<SharedDirectorTimelineDockProps> = ({
  height,
  fps: rawFps,
  shots,
  activeShotId,
  anyRunning,
  playback,
  playheadBus,
  canUseContinuity = true,
  splitting = false,
  showRunSelectCheckboxes = true,
  runSelectToggleable = false,
  runSelectEnabled = false,
  onToggleRunSelect,
  onSelectAllForRun,
  controlledPxPerSec,
  onPxPerSecChange,
  minPps = DEFAULT_MIN_PPS,
  maxPps = DEFAULT_MAX_PPS,
  shortcutsEnabled = true,
  modalOpen = false,
  onScriptModalOpenChange,
  onSeekGlobal,
  onScrubEnd,
  onTogglePlay,
  onStepFrame,
  onJumpShot,
  onCycleSpeed,
  onToggleLoop,
  onToggleMute,
  onSetVolume,
  onToggleFullscreen,
  onSelectShot,
  onJumpAndPlayShot,
  onAddShot,
  onInsertShotAt,
  onDuplicateShot,
  onDeleteShot,
  onSplitShot,
  onReorderShots,
  onResizeShotDuration,
  onTrimShot,
  getMaxShotDuration,
  onToggleShotRunSelect,
  onRunSingleShot,
  onToggleShotContinuity,
  onChangeShotContinuityOverlap,
  onToggleShotMute,
  onCopyShotPrompt,
  onCopyFullScript,
  onDownloadShotTake,
  onSubmitBatchScript,
  onResetLayout,
  onDropExternalFiles,
  videoTrackMuted = false,
  videoTrackVolume = 1,
  onToggleVideoTrackMute,
  onChangeVideoTrackVolume,
  audioTracks = [],
  libraryAudios = [],
  audioDragMime = 'application/x-tela-audio',
  resolveAudioUrl,
  onAddAudioTrack,
  onUpdateAudioTrack,
  onDeleteAudioTrack,
  onImportAudioFilesToTrack,
  onPlaceLibraryAudioToTrack,
  onPatchAudioClip,
  onMoveAudioClip,
  onSplitAudioClipAtPlayhead,
  onDuplicateAudioClip,
  onDeleteAudioClip,
  onRevealAudioFile
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const rulerRef = useRef<TimelineRulerHandle | null>(null)
  const playheadElRef = useRef<HTMLDivElement | null>(null)
  const timecodeTextRef = useRef<HTMLSpanElement | null>(null)
  const hoverBadgeRef = useRef<HTMLSpanElement | null>(null)
  const v1LaneRef = useRef<HTMLDivElement | null>(null)
  const audioLaneRefs = useRef<Record<string, HTMLDivElement | null>>({})
  const suppressShotClickRef = useRef(false)
  const activeDragCleanupRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    return () => {
      activeDragCleanupRef.current?.()
      activeDragCleanupRef.current = null
    }
  }, [])

  const initialSec =
    playheadBus
      ? playback.mode === 'source'
        ? playheadBus.get().sourceSec
        : playheadBus.get().globalMovieSec
      : playback.mode === 'source'
        ? (playback.sourceSec ?? 0)
        : (playback.globalMovieSec ?? 0)

  const livePlayheadSecRef = useRef(initialSec)
  const prevFollowSecRef = useRef(initialSec)
  const userDetachedFollowRef = useRef(false)
  const lastUserNavTsRef = useRef(0)
  const programmaticScrollRef = useRef<{ target: number; ts: number } | null>(null)
  const isScrubbingRef = useRef(false)
  const isPlayingRef = useRef(playback.isPlaying)
  isPlayingRef.current = playback.isPlaying
  const modeRef = useRef(playback.mode)
  modeRef.current = playback.mode

  const [viewMode, setViewMode] = useState<'timeline' | 'storyboard'>('timeline')
  const [headerCollapsed, setHeaderCollapsed] = useState(false)
  const [snapGuideSec, setSnapGuideSec] = useState<number | null>(null)

  const [resizingDur, setResizingDur] = useState<{ shotId: string; dur: number } | null>(null)
  const [trimmingShot, setTrimmingShot] = useState<{
    shotId: string
    edge: 'left' | 'right'
    trimStartSec: number
    trimEndSec: number
    sourceDur: number
    origVisibleDur: number
    visibleDur: number
  } | null>(null)
  const [selectedAudio, setSelectedAudio] = useState<{ trackId: string; clipId: string } | null>(null)
  const [dragAudioPreview, setDragAudioPreview] = useState<{
    trackId: string
    clipId: string
    targetTrackId: string
    startSec: number
    trimStartSec: number
    durationSec: number
  } | null>(null)
  const [dropHoverTrackId, setDropHoverTrackId] = useState<string | null>(null)
  const [editingTrackId, setEditingTrackId] = useState<string | null>(null)
  const [trackNameDraft, setTrackNameDraft] = useState('')

  const [scriptModalOpen, setScriptModalOpen] = useState(false)
  const [draggingShotId, setDraggingShotId] = useState<string | null>(null)
  const [dragOverShotId, setDragOverShotId] = useState<string | null>(null)
  const [dragOverSide, setDragOverSide] = useState<'left' | 'right'>('left')
  const [draggingClip, setDraggingClip] = useState<{
    shotId: string
    fromIdx: number
    origLeftPx: number
    widthPx: number
    ghostLeftPx: number
    insertBeforeIdx: number
  } | null>(null)
  const [isExternalFileDrag, setIsExternalFileDrag] = useState(false)

  const hasMultiTrackAudio = Boolean(onAddAudioTrack || audioTracks.length > 0)
  const headerW = headerCollapsed ? 0 : EXPANDED_HEADER_W
  const headerWRef = useRef(headerW)
  headerWRef.current = headerW

  const fps = Math.max(1, Number(rawFps) || 24)
  const fpsRef = useRef(fps)
  fpsRef.current = fps

  const anySolo = useMemo(() => audioTracks.some((t) => t.solo), [audioTracks])
  const allSelectedForRun = shots.length > 0 && shots.every((s) => s.selectedForRun)
  const renderedCount = useMemo(() => shots.filter((s) => s.hasTake).length, [shots])
  const totalAudioClips = useMemo(
    () => audioTracks.reduce((acc, t) => acc + t.clips.length, 0),
    [audioTracks]
  )

  // 当选中音频片段被外部删除时自动清理选中态
  useEffect(() => {
    if (!selectedAudio) return
    const tr = audioTracks.find((t) => t.id === selectedAudio.trackId)
    if (!tr || !tr.clips.some((c) => c.id === selectedAudio.clipId)) {
      setSelectedAudio(null)
    }
  }, [audioTracks, selectedAudio])

  const totalVideoSec = useMemo(() => {
    let accSec = 0
    shots.forEach((s) => {
      const isExpandingLeft =
        trimmingShot?.shotId === s.id &&
        trimmingShot.edge === 'left' &&
        trimmingShot.visibleDur > trimmingShot.origVisibleDur
      const durSec =
        resizingDur?.shotId === s.id
          ? resizingDur.dur
          : (trimmingShot?.shotId === s.id && trimmingShot.edge === 'right') || isExpandingLeft
            ? trimmingShot!.visibleDur
            : Math.max(0.2, Number(s.durationSec) || 5)
      accSec += durSec
    })
    return Math.max(0.5, accSec)
  }, [shots, resizingDur, trimmingShot])

  const audioMaxEndSec = useMemo(() => {
    let maxEnd = 0
    for (const tr of audioTracks) {
      for (const cl of tr.clips) {
        const st =
          dragAudioPreview && dragAudioPreview.clipId === cl.id
            ? dragAudioPreview.startSec
            : cl.startSec
        const dur =
          dragAudioPreview && dragAudioPreview.clipId === cl.id
            ? dragAudioPreview.durationSec
            : cl.durationSec
        maxEnd = Math.max(maxEnd, st + dur)
      }
    }
    return maxEnd
  }, [audioTracks, dragAudioPreview])

  const contentEndSec = Math.max(totalVideoSec, audioMaxEndSec, 0.5)
  const effectiveRulerEndSec =
    playback.mode === 'source'
      ? Math.max(0.5, playback.totalSec || contentEndSec)
      : contentEndSec

  const getLivePlayheadSec = useCallback(() => livePlayheadSecRef.current, [])
  const getLiveScrollLeft = useCallback(() => scrollRef.current?.scrollLeft ?? 0, [])

  const markUserViewportNav = useCallback(() => {
    lastUserNavTsRef.current = performance.now()
    if (isPlayingRef.current) {
      userDetachedFollowRef.current = true
    }
  }, [])

  const {
    pxPerSec,
    ppsRef,
    containerWidth,
    handPanning,
    isUserNavigating,
    stopPanAnim,
    startHandPan,
    impulseSmoothZoom,
    fitToContent: rawHandleFitZoom,
    handleScroll: rawHandleTimelineScroll
  } = useTimelineNavigation({
    scrollRef,
    rulerRef,
    enabled: viewMode === 'timeline',
    headerW,
    contentEndSec,
    playheadSec: 0,
    getPlayheadSec: getLivePlayheadSec,
    minPps,
    maxPps,
    initialPps: DEFAULT_PPS,
    controlledPps: controlledPxPerSec,
    onPpsChange: onPxPerSecChange,
    onUserNavigate: markUserViewportNav
  })

  const handleFitZoom = useCallback(() => {
    userDetachedFollowRef.current = false
    rawHandleFitZoom()
  }, [rawHandleFitZoom])

  const handleTimelineScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      rawHandleTimelineScroll(e)
      const prog = programmaticScrollRef.current
      const now = performance.now()
      const isOwnProgrammatic =
        prog !== null &&
        now - prog.ts < 140 &&
        Math.abs(e.currentTarget.scrollLeft - prog.target) <= 4
      if (!isOwnProgrammatic) {
        lastUserNavTsRef.current = now
        if (isPlayingRef.current) {
          userDetachedFollowRef.current = true
        }
      }
    },
    [rawHandleTimelineScroll]
  )

  // 每次启停播放时恢复自动跟随，避免旧的手动脱锁状态遗留
  useEffect(() => {
    userDetachedFollowRef.current = false
    prevFollowSecRef.current = livePlayheadSecRef.current
  }, [playback.isPlaying])

  // 直接更新统一播放头 DOM 位置（与 Canvas 刻度完全同一像素公式 Math.floor(headerW + sec * pps) + 0.5）
  const syncPlayheadTransform = useCallback(
    (sec: number) => {
      const node = playheadElRef.current
      if (!node) return
      const x = Math.floor(headerWRef.current + Math.max(0, sec) * ppsRef.current) + 0.5
      node.style.transform = `translate3d(${x}px, 0, 0)`
    },
    [ppsRef]
  )

  const followPlayheadInViewport = useCallback(
    (sec: number) => {
      const prevSec = prevFollowSecRef.current
      prevFollowSecRef.current = sec
      if (!isPlayingRef.current || isScrubbingRef.current || !scrollRef.current) return
      if (isUserNavigating()) return

      const now = performance.now()
      if (now - lastUserNavTsRef.current < 320) return

      const el = scrollRef.current
      const maxSl = Math.max(0, el.scrollWidth - el.clientWidth)
      if (maxSl <= 1) return

      const x = headerWRef.current + sec * ppsRef.current
      const viewLeft = el.scrollLeft
      const viewRight = viewLeft + el.clientWidth

      // 用户播放时主动拖拽滚动条/滚轮查看轨道其他区域：保持用户视口，绝不反向抢夺导致前后跳动；
      // 仅当播放头自然回到当前可见视口内部（或重启播放/拖动播放头）时才平滑恢复自动跟随。
      if (userDetachedFollowRef.current) {
        if (x >= viewLeft + 32 && x <= viewRight - 48) {
          userDetachedFollowRef.current = false
        } else {
          return
        }
      }

      const rightEdge = viewRight - 40
      const jumpedBackward = sec < prevSec - 0.25

      if (x > rightEdge && viewLeft < maxSl - 1) {
        const nextSl = Math.min(maxSl, Math.max(0, x - el.clientWidth * 0.28))
        if (nextSl > viewLeft + 2) {
          programmaticScrollRef.current = { target: nextSl, ts: now }
          el.scrollLeft = nextSl
          rulerRef.current?.redraw(nextSl)
        }
      } else if (jumpedBackward && x < viewLeft + 8 && viewLeft > 1) {
        // 仅当播放头本身真实回跳（如循环回到 00:00）时才向前回滚视口
        const nextSl = Math.max(0, Math.min(maxSl, x - 48))
        if (Math.abs(nextSl - viewLeft) >= 2) {
          programmaticScrollRef.current = { target: nextSl, ts: now }
          el.scrollLeft = nextSl
          rulerRef.current?.redraw(nextSl)
        }
      }
    },
    [ppsRef, isUserNavigating]
  )

  // 模式 A：订阅高频 PlayheadBus（60/120fps 直接驱动 GPU transform，0 React 重渲染）
  useEffect(() => {
    if (!playheadBus) return
    return playheadBus.subscribe((snap) => {
      const sec = modeRef.current === 'source' ? snap.sourceSec : snap.globalMovieSec
      livePlayheadSecRef.current = sec
      syncPlayheadTransform(sec)
      if (timecodeTextRef.current) {
        timecodeTextRef.current.textContent = formatTimecode(snap.currentSec, fpsRef.current)
      }
      followPlayheadInViewport(sec)
    })
  }, [playheadBus, syncPlayheadTransform, followPlayheadInViewport])

  // 模式 B：未传入 PlayheadBus 时（例如 WebUI），同步 playback props 到同一个统一 DOM 播放头
  const propPlayheadSec =
    playback.mode === 'source' ? (playback.sourceSec ?? 0) : (playback.globalMovieSec ?? 0)
  const propCurrentSec = playback.currentSec ?? propPlayheadSec
  useLayoutEffect(() => {
    if (playheadBus || isScrubbingRef.current) return
    livePlayheadSecRef.current = propPlayheadSec
    syncPlayheadTransform(propPlayheadSec)
    if (timecodeTextRef.current) {
      timecodeTextRef.current.textContent = formatTimecode(propCurrentSec, fpsRef.current)
    }
    followPlayheadInViewport(propPlayheadSec)
  }, [playheadBus, propPlayheadSec, propCurrentSec, syncPlayheadTransform, followPlayheadInViewport])

  // 缩放或折叠轨道栏时在浏览器绘制前同步播放头位置，避免 1 帧偏移
  useLayoutEffect(() => {
    syncPlayheadTransform(livePlayheadSecRef.current)
  }, [pxPerSec, headerW, viewMode, syncPlayheadTransform])

  const handleScriptDialogChange = useCallback(
    (open: boolean) => {
      setScriptModalOpen(open)
      onScriptModalOpenChange?.(open)
    },
    [onScriptModalOpenChange]
  )

  // 标尺悬停时间码浮标（直接操作 DOM，零 React 重渲染）
  const handleRulerHover = useCallback(
    (info: { sec: number; viewportX: number } | null) => {
      const el = hoverBadgeRef.current
      if (!el) return
      if (!info) {
        el.style.opacity = '0'
        return
      }
      const clampedX = Math.max(28, Math.min(containerWidth - 28, info.viewportX))
      el.textContent = formatTimecode(info.sec, fpsRef.current)
      el.style.transform = `translate3d(${clampedX}px, 0, 0) translateX(-50%)`
      el.style.opacity = '1'
    },
    [containerWidth]
  )

  // 标尺或游标头拖拽定位（120Hz 跟手 + 左右边缘自动滚屏）
  const handleScrubToSec = useCallback(
    (sec: number) => {
      const clamped = Math.max(0, sec)
      userDetachedFollowRef.current = false
      prevFollowSecRef.current = clamped
      livePlayheadSecRef.current = clamped
      syncPlayheadTransform(clamped)
      if (timecodeTextRef.current) {
        timecodeTextRef.current.textContent = formatTimecode(clamped, fpsRef.current)
      }
      onSeekGlobal(clamped, true)
    },
    [onSeekGlobal, syncPlayheadTransform]
  )

  const startPlayheadHandleDrag = useCallback(
    (e: React.PointerEvent) => {
      if (e.button !== 0) return
      e.stopPropagation()
      e.preventDefault()
      stopPanAnim()
      isScrubbingRef.current = true

      let latestClientX = e.clientX
      let edgeRafId = 0

      const updateFromClientX = (clientX: number) => {
        const el = scrollRef.current
        if (!el) return
        const rect = el.getBoundingClientRect()
        const vx = clientX - rect.left
        const sec = Math.max(0, (vx + el.scrollLeft - headerWRef.current) / Math.max(1, ppsRef.current))
        handleScrubToSec(sec)
      }

      const edgeAutoScroll = () => {
        const el = scrollRef.current
        if (!el || !isScrubbingRef.current) return
        const rect = el.getBoundingClientRect()
        const margin = 36
        let delta = 0
        if (latestClientX > rect.right - margin) {
          delta = Math.min(26, (latestClientX - (rect.right - margin)) * 0.45)
        } else if (latestClientX < rect.left + margin) {
          delta = -Math.min(26, (rect.left + margin - latestClientX) * 0.45)
        }
        if (Math.abs(delta) > 0.5) {
          const maxSl = Math.max(0, el.scrollWidth - el.clientWidth)
          const nextSl = Math.max(0, Math.min(maxSl, el.scrollLeft + delta))
          if (Math.abs(nextSl - el.scrollLeft) > 0.2) {
            el.scrollLeft = nextSl
            rulerRef.current?.redraw(nextSl)
            updateFromClientX(latestClientX)
          }
        }
        edgeRafId = requestAnimationFrame(edgeAutoScroll)
      }

      updateFromClientX(e.clientX)
      edgeRafId = requestAnimationFrame(edgeAutoScroll)

      const onMove = (ev: PointerEvent) => {
        latestClientX = ev.clientX
        updateFromClientX(ev.clientX)
      }
      const onUp = () => {
        cleanup()
        onScrubEnd?.()
      }
      const cleanup = () => {
        isScrubbingRef.current = false
        if (edgeRafId) {
          cancelAnimationFrame(edgeRafId)
          edgeRafId = 0
        }
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onUp)
        if (activeDragCleanupRef.current === cleanup) activeDragCleanupRef.current = null
      }

      activeDragCleanupRef.current?.()
      activeDragCleanupRef.current = cleanup
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onUp)
    },
    [stopPanAnim, ppsRef, handleScrubToSec, onScrubEnd]
  )

  // 纯线性时间坐标系
  const videoLayout = useMemo(() => {
    const items: Array<{
      shot: SharedTimelineShot
      index: number
      startSec: number
      durSec: number
      leftPx: number
      widthPx: number
    }> = []
    let accSec = 0
    shots.forEach((s, index) => {
      // 拖右边缘或向左外扩恢复已裁开头时实时波纹更新右侧片段位置（绝不压盖上一镜）；向内裁左边缘时保持槽位锚定并展示可拉回虚线区
      const isExpandingLeft =
        trimmingShot?.shotId === s.id &&
        trimmingShot.edge === 'left' &&
        trimmingShot.visibleDur > trimmingShot.origVisibleDur
      const durSec =
        resizingDur?.shotId === s.id
          ? resizingDur.dur
          : (trimmingShot?.shotId === s.id && trimmingShot.edge === 'right') || isExpandingLeft
            ? trimmingShot!.visibleDur
            : Math.max(0.2, Number(s.durationSec) || 5)
      items.push({
        shot: s,
        index,
        startSec: accSec,
        durSec,
        leftPx: accSec * pxPerSec,
        widthPx: Math.max(16, durSec * pxPerSec)
      })
      accSec += durSec
    })
    return { items, totalSec: Math.max(0.5, accSec) }
  }, [shots, pxPerSec, resizingDur, trimmingShot])

  const timelineLaneWidthPx = useMemo(() => {
    const padSec = Math.max(8, 260 / Math.max(1, pxPerSec))
    const contentPx = Math.ceil((effectiveRulerEndSec + padSec) * pxPerSec)
    return Math.max(containerWidth, contentPx)
  }, [effectiveRulerEndSec, pxPerSec, containerWidth])

  // 磁性吸附锚点集合
  const getSnapTargets = useCallback(
    (excludeClipId?: string): number[] => {
      const pts = new Set<number>([0, livePlayheadSecRef.current])
      for (const seg of videoLayout.items) {
        pts.add(seg.startSec)
        pts.add(seg.startSec + seg.durSec)
      }
      for (const tr of audioTracks) {
        for (const cl of tr.clips) {
          if (cl.id === excludeClipId) continue
          pts.add(cl.startSec)
          pts.add(cl.startSec + cl.durationSec)
        }
      }
      return Array.from(pts)
    },
    [videoLayout.items, audioTracks]
  )

  const snapTimeSec = useCallback(
    (rawSec: number, excludeClipId?: string): { sec: number; snappedTo: number | null } => {
      const clamped = Math.max(0, rawSec)
      const thresholdSec = SNAP_THRESHOLD_PX / Math.max(1, ppsRef.current)
      let best: number | null = null
      let bestDist = thresholdSec
      for (const t of getSnapTargets(excludeClipId)) {
        const d = Math.abs(clamped - t)
        if (d <= bestDist) {
          bestDist = d
          best = t
        }
      }
      if (best !== null) {
        return { sec: Number(best.toFixed(3)), snappedTo: best }
      }
      return { sec: Number(clamped.toFixed(2)), snappedTo: null }
    },
    [ppsRef, getSnapTargets]
  )

  // 智能剃刀：选中音频且播放头在音频内部 -> 切音频；否则切分镜
  const handleSmartRazor = useCallback(() => {
    const curSec = livePlayheadSecRef.current
    if (selectedAudio && onSplitAudioClipAtPlayhead) {
      const tr = audioTracks.find((t) => t.id === selectedAudio.trackId)
      const cl = tr?.clips.find((c) => c.id === selectedAudio.clipId)
      if (cl && curSec > cl.startSec + 0.2 && curSec < cl.startSec + cl.durationSec - 0.2) {
        onSplitAudioClipAtPlayhead(selectedAudio.trackId, selectedAudio.clipId, curSec)
        return
      }
    }
    onSplitShot(undefined, curSec)
  }, [selectedAudio, audioTracks, onSplitAudioClipAtPlayhead, onSplitShot])

  // 智能删除：优先删选中音频，否则删当前视频分镜
  const handleSmartDelete = useCallback(() => {
    if (selectedAudio && onDeleteAudioClip) {
      const tr = audioTracks.find((t) => t.id === selectedAudio.trackId)
      const cl = tr?.clips.find((c) => c.id === selectedAudio.clipId)
      if (tr && !tr.locked && cl) {
        onDeleteAudioClip(tr.id, cl)
        setSelectedAudio(null)
        return
      }
    }
    const targetId = activeShotId || shots[0]?.id
    if (targetId) {
      onDeleteShot(targetId)
    }
  }, [selectedAudio, audioTracks, onDeleteAudioClip, activeShotId, shots, onDeleteShot])

  // 智能复制：优先复制选中音频，否则复制当前视频分镜
  const handleSmartDuplicate = useCallback(() => {
    if (selectedAudio && onDuplicateAudioClip) {
      const tr = audioTracks.find((t) => t.id === selectedAudio.trackId)
      const cl = tr?.clips.find((c) => c.id === selectedAudio.clipId)
      if (tr && !tr.locked && cl) {
        onDuplicateAudioClip(tr.id, cl)
        return
      }
    }
    const idx = shots.findIndex((s) => s.id === activeShotId)
    const safeIdx = idx >= 0 ? idx : 0
    const target = shots[safeIdx]
    if (target) {
      onDuplicateShot(target.id, safeIdx)
    }
  }, [selectedAudio, audioTracks, onDuplicateAudioClip, shots, activeShotId, onDuplicateShot])

  // 全局常规 NLE 快捷键（安全忽略输入框、下拉菜单与弹窗）
  useEffect(() => {
    if (!shortcutsEnabled || modalOpen || scriptModalOpen) return

    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableOrPopupTarget(e.target)) return
      if (document.querySelector('[role="dialog"]:not([data-state="closed"]), [role="alertdialog"]:not([data-state="closed"])')) return
      const key = e.key.toLowerCase()
      const mod = e.ctrlKey || e.metaKey

      // Ctrl/Cmd+B：剃刀切分
      if (mod && !e.altKey && !e.shiftKey && key === 'b') {
        e.preventDefault()
        handleSmartRazor()
        return
      }

      // Ctrl/Cmd+D：复制当前选中片段
      if (mod && !e.altKey && !e.shiftKey && key === 'd') {
        e.preventDefault()
        handleSmartDuplicate()
        return
      }

      // Ctrl/Cmd+0 或 Shift+Z：适配全片宽度
      if (((mod && key === '0') || (!mod && !e.altKey && e.shiftKey && key === 'z')) && viewMode === 'timeline') {
        e.preventDefault()
        handleFitZoom()
        return
      }

      // Ctrl/Cmd +/-：缩放时间轴
      if (mod && !e.altKey && (e.key === '=' || e.key === '+') && viewMode === 'timeline') {
        e.preventDefault()
        impulseSmoothZoom(1.28)
        return
      }
      if (mod && !e.altKey && (e.key === '-' || e.key === '_') && viewMode === 'timeline') {
        e.preventDefault()
        impulseSmoothZoom(1 / 1.28)
        return
      }

      // 其余单键快捷键在按住 Ctrl/Meta 时不拦截
      if (mod) return

      // Alt+← / Alt+→：移动当前分镜顺序
      if (e.altKey && !e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        const idx = shots.findIndex((s) => s.id === activeShotId)
        if (idx >= 0) {
          const targetIdx = e.key === 'ArrowLeft' ? idx - 1 : idx + 1
          if (targetIdx >= 0 && targetIdx < shots.length) {
            e.preventDefault()
            onReorderShots(idx, targetIdx)
          }
        }
        return
      }

      if (e.altKey) return

      // Space / K：播放暂停
      if (e.code === 'Space' || (!e.shiftKey && key === 'k')) {
        e.preventDefault()
        onTogglePlay()
        return
      }

      // Delete / Backspace：删除选中音频或当前分镜
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        handleSmartDelete()
        return
      }

      // B / C / S：在播放头处分割片段（兼容剪映/Premiere/达芬奇/Vegas 习惯）
      if (!e.shiftKey && (key === 'b' || key === 'c' || key === 's')) {
        e.preventDefault()
        handleSmartRazor()
        return
      }

      // Shift+←/→ 或 [ / ]：切换上/下一镜
      if ((e.shiftKey && e.key === 'ArrowLeft') || e.key === '[') {
        e.preventDefault()
        onJumpShot(-1)
        return
      }
      if ((e.shiftKey && e.key === 'ArrowRight') || e.key === ']') {
        e.preventDefault()
        onJumpShot(1)
        return
      }

      // ← / →：逐帧后退 / 前进
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        onStepFrame(-1)
        return
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault()
        onStepFrame(1)
        return
      }

      // Home / End：跳转片头 / 片尾
      if (e.key === 'Home') {
        e.preventDefault()
        livePlayheadSecRef.current = 0
        syncPlayheadTransform(0)
        onSeekGlobal(0, false)
        return
      }
      if (e.key === 'End') {
        e.preventDefault()
        const endSec = Math.max(0, effectiveRulerEndSec - 0.04)
        livePlayheadSecRef.current = endSec
        syncPlayheadTransform(endSec)
        onSeekGlobal(endSec, false)
        return
      }

      // + / - / 0：快捷缩放与适配
      if (viewMode === 'timeline') {
        if (e.key === '=' || e.key === '+') {
          e.preventDefault()
          impulseSmoothZoom(1.28)
          return
        }
        if (e.key === '-' || e.key === '_') {
          e.preventDefault()
          impulseSmoothZoom(1 / 1.28)
          return
        }
        if (e.key === '0' && !e.shiftKey) {
          e.preventDefault()
          handleFitZoom()
          return
        }
      }

      // M：主静音切换
      if (!e.shiftKey && key === 'm') {
        e.preventDefault()
        onToggleMute()
        return
      }

      // F：全屏审片
      if (!e.shiftKey && key === 'f') {
        e.preventDefault()
        onToggleFullscreen()
        return
      }

      // L：循环开关
      if (!e.shiftKey && key === 'l') {
        e.preventDefault()
        onToggleLoop()
        return
      }

      // Escape：取消音频片段选中
      if (e.key === 'Escape' && selectedAudio) {
        e.preventDefault()
        setSelectedAudio(null)
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    shortcutsEnabled,
    modalOpen,
    scriptModalOpen,
    viewMode,
    shots,
    activeShotId,
    effectiveRulerEndSec,
    selectedAudio,
    handleSmartRazor,
    handleSmartDelete,
    handleSmartDuplicate,
    handleFitZoom,
    impulseSmoothZoom,
    syncPlayheadTransform,
    onReorderShots,
    onTogglePlay,
    onJumpShot,
    onStepFrame,
    onSeekGlobal,
    onToggleMute,
    onToggleFullscreen,
    onToggleLoop
  ])

  // 分镜边缘拖拽调时长（RAF 节流 + Shift 支持 0.1s 精调）
  const startShotEdgeResize = (e: React.PointerEvent, shot: SharedTimelineShot) => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    stopPanAnim()
    const startX = e.clientX
    const startDur = Math.max(0.5, Number(shot.durationSec) || 5)
    const maxDur = getMaxShotDuration ? getMaxShotDuration(shot.id) : Math.max(12, startDur)
    let latestDur = startDur
    let rafId = 0
    setResizingDur({ shotId: shot.id, dur: startDur })

    const onMove = (ev: PointerEvent) => {
      const deltaSec = (ev.clientX - startX) / Math.max(10, ppsRef.current)
      const step = ev.shiftKey ? 0.1 : 0.5
      const snapped = Math.round((startDur + deltaSec) / step) * step
      const nextDur = Number(Math.max(0.5, Math.min(maxDur, snapped)).toFixed(1))
      if (nextDur === latestDur) return
      latestDur = nextDur
      if (!rafId) {
        rafId = requestAnimationFrame(() => {
          rafId = 0
          setResizingDur({ shotId: shot.id, dur: latestDur })
        })
      }
    }

    const cleanup = () => {
      if (rafId) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      setResizingDur(null)
      if (activeDragCleanupRef.current === cleanup) activeDragCleanupRef.current = null
    }

    const onUp = () => {
      cleanup()
      if (Math.abs(latestDur - startDur) >= 0.05) {
        onResizeShotDuration(shot.id, latestDur)
      }
    }

    activeDragCleanupRef.current?.()
    activeDragCleanupRef.current = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  // 已出片镜头首尾非破坏性双向裁剪（向内裁切，向外拉回，严格不超过原视频总时长）
  const startShotTrim = (
    e: React.PointerEvent,
    shot: SharedTimelineShot,
    segStartSec: number,
    edge: 'left' | 'right'
  ) => {
    if (e.button !== 0 || !onTrimShot) return
    e.stopPropagation()
    e.preventDefault()
    stopPanAnim()

    const sourceDur = Math.max(0.2, Number(shot.sourceDurationSec) || Number(shot.durationSec) || 5)
    const minVisible = Math.min(0.2, sourceDur)
    const origTrimStart = Math.max(0, Math.min(sourceDur - minVisible, Number(shot.trimStartSec) || 0))
    const origTrimEnd = Math.max(
      0,
      Math.min(sourceDur - origTrimStart - minVisible, Number(shot.trimEndSec) || 0)
    )
    const origVisibleDur = Math.max(minVisible, sourceDur - origTrimStart - origTrimEnd)

    const startX = e.clientX
    let rafId = 0
    let latestSnap: number | null = null
    let latest = {
      shotId: shot.id,
      edge,
      trimStartSec: origTrimStart,
      trimEndSec: origTrimEnd,
      sourceDur,
      origVisibleDur,
      visibleDur: origVisibleDur
    }
    setTrimmingShot(latest)

    const onMove = (ev: PointerEvent) => {
      const deltaSec = (ev.clientX - startX) / Math.max(1, ppsRef.current)
      let nextTrimStart = origTrimStart
      let nextTrimEnd = origTrimEnd
      let snappedTo: number | null = null

      if (edge === 'left') {
        const maxTrimStart = Math.max(0, sourceDur - origTrimEnd - minVisible)
        let rawTrimStart = Math.max(0, Math.min(maxTrimStart, origTrimStart + deltaSec))
        // 仅在向内裁剪（rawTrimStart >= origTrimStart）时吸附时间轴锚点；
        // 向外恢复开头时 visualLeftSec 位于槽位左侧（首镜为负值），跳过吸附以免被 0 秒钳制锁死
        if (!ev.altKey && rawTrimStart >= origTrimStart) {
          const visualLeftSec = segStartSec + (rawTrimStart - origTrimStart)
          if (visualLeftSec >= 0) {
            const snapped = snapTimeSec(visualLeftSec)
            if (snapped.snappedTo !== null) {
              const candidate = origTrimStart + (snapped.sec - segStartSec)
              if (candidate >= 0 && candidate <= maxTrimStart) {
                rawTrimStart = candidate
                snappedTo = snapped.snappedTo
              }
            }
          }
        }
        if (rawTrimStart < 0.03) rawTrimStart = 0
        nextTrimStart = Number(Math.max(0, Math.min(maxTrimStart, rawTrimStart)).toFixed(2))
      } else {
        const maxTrimEnd = Math.max(0, sourceDur - origTrimStart - minVisible)
        let rawTrimEnd = Math.max(0, Math.min(maxTrimEnd, origTrimEnd - deltaSec))
        if (!ev.altKey) {
          const visualRightSec = segStartSec + (sourceDur - origTrimStart - rawTrimEnd)
          const snapped = snapTimeSec(visualRightSec)
          if (snapped.snappedTo !== null) {
            const candidate = sourceDur - origTrimStart - (snapped.sec - segStartSec)
            if (candidate >= 0 && candidate <= maxTrimEnd) {
              rawTrimEnd = candidate
              snappedTo = snapped.snappedTo
            }
          }
        }
        if (rawTrimEnd < 0.03) rawTrimEnd = 0
        nextTrimEnd = Number(Math.max(0, Math.min(maxTrimEnd, rawTrimEnd)).toFixed(2))
      }

      const visibleDur = Number(
        Math.max(minVisible, sourceDur - nextTrimStart - nextTrimEnd).toFixed(2)
      )
      latest = {
        ...latest,
        trimStartSec: nextTrimStart,
        trimEndSec: nextTrimEnd,
        visibleDur
      }
      latestSnap = snappedTo
      if (!rafId) {
        rafId = requestAnimationFrame(() => {
          rafId = 0
          setSnapGuideSec(latestSnap)
          setTrimmingShot({ ...latest })
        })
      }
    }

    const cleanup = () => {
      if (rafId) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      setSnapGuideSec(null)
      setTrimmingShot(null)
      if (activeDragCleanupRef.current === cleanup) activeDragCleanupRef.current = null
    }

    const onUp = () => {
      cleanup()
      if (
        Math.abs(latest.trimStartSec - origTrimStart) >= 0.01 ||
        Math.abs(latest.trimEndSec - origTrimEnd) >= 0.01
      ) {
        onTrimShot(shot.id, latest.trimStartSec, latest.trimEndSec)
      }
    }

    activeDragCleanupRef.current?.()
    activeDragCleanupRef.current = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  // V1 轨道片段组件指针拖拽排序（拖动完整片段卡片本体而非缩略图，支持边缘自动滚屏与插入指示线）
  const startShotClipDrag = (
    e: React.PointerEvent,
    shot: SharedTimelineShot,
    fromIdx: number,
    origLeftPx: number,
    widthPx: number
  ) => {
    if (e.button !== 0 || resizingDur || trimmingShot || shots.length <= 1) return
    const target = e.target as HTMLElement | null
    if (target?.closest('button, input, [role="checkbox"], [data-no-clip-drag="true"]')) {
      return
    }
    e.stopPropagation()
    stopPanAnim()

    const startX = e.clientX
    const startY = e.clientY
    const startScrollLeft = scrollRef.current?.scrollLeft ?? 0
    const snapshotItems = videoLayout.items.map((it) => ({
      leftPx: it.leftPx,
      widthPx: it.widthPx
    }))

    let moved = false
    let rafId = 0
    let edgeRafId = 0
    let latestClientX = e.clientX
    let latestState = {
      shotId: shot.id,
      fromIdx,
      origLeftPx,
      widthPx,
      ghostLeftPx: origLeftPx,
      insertBeforeIdx: fromIdx
    }

    const computeAtClientX = (clientX: number) => {
      const scrollEl = scrollRef.current
      const laneEl = v1LaneRef.current
      const curScrollLeft = scrollEl?.scrollLeft ?? startScrollLeft
      const dx = clientX - startX + (curScrollLeft - startScrollLeft)
      const ghostLeftPx = Math.max(0, origLeftPx + dx)

      let pointerLaneX = ghostLeftPx + widthPx * 0.5
      if (laneEl) {
        const laneRect = laneEl.getBoundingClientRect()
        pointerLaneX = Math.max(0, clientX - laneRect.left)
      }

      let insertBeforeIdx = snapshotItems.length
      for (let i = 0; i < snapshotItems.length; i++) {
        const item = snapshotItems[i]
        if (pointerLaneX < item.leftPx + item.widthPx * 0.5) {
          insertBeforeIdx = i
          break
        }
      }

      latestState = {
        ...latestState,
        ghostLeftPx,
        insertBeforeIdx
      }
      if (!rafId) {
        rafId = requestAnimationFrame(() => {
          rafId = 0
          setDraggingClip({ ...latestState })
        })
      }
    }

    const edgeAutoScroll = () => {
      if (!moved) return
      const el = scrollRef.current
      if (el) {
        const rect = el.getBoundingClientRect()
        const margin = 44
        let delta = 0
        if (latestClientX > rect.right - margin) {
          delta = Math.min(24, (latestClientX - (rect.right - margin)) * 0.42)
        } else if (latestClientX < rect.left + margin) {
          delta = -Math.min(24, (rect.left + margin - latestClientX) * 0.42)
        }
        if (Math.abs(delta) > 0.5) {
          const maxSl = Math.max(0, el.scrollWidth - el.clientWidth)
          const nextSl = Math.max(0, Math.min(maxSl, el.scrollLeft + delta))
          if (Math.abs(nextSl - el.scrollLeft) > 0.2) {
            el.scrollLeft = nextSl
            rulerRef.current?.redraw(nextSl)
            computeAtClientX(latestClientX)
          }
        }
      }
      edgeRafId = requestAnimationFrame(edgeAutoScroll)
    }

    const cleanup = () => {
      if (rafId) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
      if (edgeRafId) {
        cancelAnimationFrame(edgeRafId)
        edgeRafId = 0
      }
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('keydown', onKeyDown)
      setDraggingClip(null)
      if (activeDragCleanupRef.current === cleanup) activeDragCleanupRef.current = null
    }

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        cleanup()
      }
    }

    const onMove = (ev: PointerEvent) => {
      latestClientX = ev.clientX
      if (!moved) {
        if (Math.abs(ev.clientX - startX) < 5 && Math.abs(ev.clientY - startY) < 5) {
          return
        }
        moved = true
        suppressShotClickRef.current = true
        edgeRafId = requestAnimationFrame(edgeAutoScroll)
      }
      ev.preventDefault()
      computeAtClientX(ev.clientX)
    }

    const onCancel = () => {
      cleanup()
      if (moved) {
        setTimeout(() => {
          suppressShotClickRef.current = false
        }, 0)
      }
    }

    const onUp = () => {
      const wasMoved = moved
      const finalState = latestState
      cleanup()
      if (!wasMoved) return
      setTimeout(() => {
        suppressShotClickRef.current = false
      }, 0)
      const targetIdx =
        finalState.insertBeforeIdx > finalState.fromIdx
          ? finalState.insertBeforeIdx - 1
          : finalState.insertBeforeIdx
      if (targetIdx !== finalState.fromIdx && targetIdx >= 0 && targetIdx < shots.length) {
        onReorderShots(finalState.fromIdx, targetIdx)
      }
    }

    activeDragCleanupRef.current?.()
    activeDragCleanupRef.current = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('keydown', onKeyDown)
  }

  // 故事板模式分镜拖拽排序（精确支持左/右半区插入）
  const handleDropReorderShot = (fromId: string, toId: string, side: 'left' | 'right') => {
    if (fromId === toId) return
    const fromIdx = shots.findIndex((s) => s.id === fromId)
    const toIdx = shots.findIndex((s) => s.id === toId)
    if (fromIdx < 0 || toIdx < 0) return
    let target = side === 'right' ? toIdx + 1 : toIdx
    if (fromIdx < target) target -= 1
    if (target !== fromIdx && target >= 0 && target < shots.length) {
      onReorderShots(fromIdx, target)
    }
  }

  // 音频片段水平拖拽 + 跨轨拖拽（RAF 合并更新）
  const startAudioClipMove = (
    e: React.PointerEvent,
    trackId: string,
    clip: SharedAudioClip
  ) => {
    if (!onMoveAudioClip) return
    e.stopPropagation()
    stopPanAnim()
    const startX = e.clientX
    const startY = e.clientY
    const origStart = clip.startSec
    let moved = false
    let rafId = 0
    let latestSnap: number | null = null
    let latest = {
      trackId,
      clipId: clip.id,
      targetTrackId: trackId,
      startSec: origStart,
      trimStartSec: clip.trimStartSec || 0,
      durationSec: clip.durationSec
    }

    const onMove = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - startX) < 3 && Math.abs(ev.clientY - startY) < 3) {
        return
      }
      moved = true
      const deltaSec = (ev.clientX - startX) / Math.max(1, ppsRef.current)
      const rawStart = Math.max(0, origStart + deltaSec)
      const { sec: snappedStart, snappedTo } = snapTimeSec(rawStart, clip.id)

      let targetTrack = latest.targetTrackId
      for (const tr of audioTracks) {
        if (tr.locked) continue
        const laneEl = audioLaneRefs.current[tr.id]
        if (!laneEl) continue
        const r = laneEl.getBoundingClientRect()
        if (ev.clientY >= r.top && ev.clientY <= r.bottom) {
          targetTrack = tr.id
          break
        }
      }

      latest = { ...latest, targetTrackId: targetTrack, startSec: snappedStart }
      latestSnap = snappedTo
      if (!rafId) {
        rafId = requestAnimationFrame(() => {
          rafId = 0
          setSnapGuideSec(latestSnap)
          setDragAudioPreview({ ...latest })
        })
      }
    }

    const cleanup = () => {
      if (rafId) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      setSnapGuideSec(null)
      setDragAudioPreview(null)
      if (activeDragCleanupRef.current === cleanup) activeDragCleanupRef.current = null
    }

    const onUp = () => {
      cleanup()
      if (!moved) return
      const movedTrack = latest.targetTrackId !== trackId
      const movedTime = Math.abs(latest.startSec - origStart) >= 0.01
      if (!movedTrack && !movedTime) return
      onMoveAudioClip(trackId, latest.targetTrackId, clip.id, latest.startSec)
      if (movedTrack) {
        setSelectedAudio({ trackId: latest.targetTrackId, clipId: clip.id })
      }
    }

    activeDragCleanupRef.current?.()
    activeDragCleanupRef.current = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  // 音频片段左右边缘裁切（RAF 合并更新）
  const startAudioClipTrim = (
    e: React.PointerEvent,
    trackId: string,
    clip: SharedAudioClip,
    edge: 'left' | 'right'
  ) => {
    if (!onPatchAudioClip) return
    e.stopPropagation()
    e.preventDefault()
    stopPanAnim()
    const startX = e.clientX
    const origStart = clip.startSec
    const origTrim = clip.trimStartSec || 0
    const origDur = clip.durationSec
    const srcDur = Math.max(origTrim + origDur, clip.sourceDurationSec || origDur)
    let rafId = 0
    let latestSnap: number | null = null
    let latest = {
      trackId,
      clipId: clip.id,
      targetTrackId: trackId,
      startSec: origStart,
      trimStartSec: origTrim,
      durationSec: origDur
    }

    const onMove = (ev: PointerEvent) => {
      const deltaSec = (ev.clientX - startX) / Math.max(1, ppsRef.current)
      if (edge === 'right') {
        const maxDur = Math.max(0.2, srcDur - origTrim)
        const rawEnd = origStart + Math.max(0.2, Math.min(maxDur, origDur + deltaSec))
        const { sec: snappedEnd, snappedTo } = snapTimeSec(rawEnd, clip.id)
        const nextDur = Math.max(0.2, Math.min(maxDur, Number((snappedEnd - origStart).toFixed(2))))
        latest = { ...latest, durationSec: nextDur }
        latestSnap = snappedTo
      } else {
        const endSec = origStart + origDur
        const minDelta = -Math.min(origStart, origTrim)
        const maxDelta = origDur - 0.2
        const clampedDelta = Math.max(minDelta, Math.min(maxDelta, deltaSec))
        const rawStart = origStart + clampedDelta
        const { sec: snappedStart, snappedTo } = snapTimeSec(rawStart, clip.id)
        const effStart = Math.max(origStart + minDelta, Math.min(endSec - 0.2, snappedStart))
        const shift = effStart - origStart
        latest = {
          ...latest,
          startSec: Number(effStart.toFixed(2)),
          trimStartSec: Number(Math.max(0, origTrim + shift).toFixed(2)),
          durationSec: Number(Math.max(0.2, origDur - shift).toFixed(2))
        }
        latestSnap = snappedTo
      }
      if (!rafId) {
        rafId = requestAnimationFrame(() => {
          rafId = 0
          setSnapGuideSec(latestSnap)
          setDragAudioPreview({ ...latest })
        })
      }
    }

    const cleanup = () => {
      if (rafId) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      setSnapGuideSec(null)
      setDragAudioPreview(null)
      if (activeDragCleanupRef.current === cleanup) activeDragCleanupRef.current = null
    }

    const onUp = () => {
      cleanup()
      const nextFadeIn = Math.min(clip.fadeInSec || 0, latest.durationSec)
      const nextFadeOut = Math.min(clip.fadeOutSec || 0, Math.max(0, latest.durationSec - nextFadeIn))
      onPatchAudioClip(trackId, clip.id, {
        startSec: latest.startSec,
        trimStartSec: latest.trimStartSec,
        durationSec: latest.durationSec,
        ...(Math.abs(nextFadeIn - (clip.fadeInSec || 0)) > 0.005
          ? { fadeInSec: Number(nextFadeIn.toFixed(2)) }
          : {}),
        ...(Math.abs(nextFadeOut - (clip.fadeOutSec || 0)) > 0.005
          ? { fadeOutSec: Number(nextFadeOut.toFixed(2)) }
          : {})
      })
    }

    activeDragCleanupRef.current?.()
    activeDragCleanupRef.current = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  const handleLaneDropAsset = (e: React.DragEvent<HTMLDivElement>, track: SharedAudioTrack) => {
    setDropHoverTrackId(null)
    if (track.locked || !onPlaceLibraryAudioToTrack) return
    const raw = e.dataTransfer.getData(audioDragMime)
    if (!raw) return
    e.preventDefault()
    try {
      const payload = JSON.parse(raw) as { relPath?: string; name?: string }
      if (!payload.relPath) return
      const laneEl = audioLaneRefs.current[track.id]
      const rect = laneEl?.getBoundingClientRect()
      const relX = rect ? Math.max(0, e.clientX - rect.left) : 0
      const atSec = Math.max(0, relX / Math.max(1, ppsRef.current))
      onPlaceLibraryAudioToTrack(track.id, payload.relPath, payload.name || '音频', atSec)
    } catch {
      // ignore invalid drag payload
    }
  }

  const commitTrackRename = (trackId: string) => {
    const clean = trackNameDraft.trim()
    setEditingTrackId(null)
    if (clean && onUpdateAudioTrack) {
      onUpdateAudioTrack(trackId, { name: clean })
    }
  }

  const handleExternalDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!onDropExternalFiles || draggingShotId !== null) return
    if (e.dataTransfer?.types.includes('Files')) {
      e.preventDefault()
      setIsExternalFileDrag(true)
    }
  }

  const handleExternalDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setIsExternalFileDrag(false)
    }
  }

  const handleExternalDrop = (e: React.DragEvent<HTMLDivElement>) => {
    setIsExternalFileDrag(false)
    if (!onDropExternalFiles || draggingShotId !== null) return
    const files = e.dataTransfer?.files
    if (files && files.length) {
      e.preventDefault()
      onDropExternalFiles(Array.from(files))
    }
  }

  const renderShotContextMenu = (shot: SharedTimelineShot, idx: number) => (
    <ContextMenuContent className="w-56">
      <ContextMenuLabel>
        镜 {String(idx + 1).padStart(2, '0')} · {shot.title}
      </ContextMenuLabel>
      <ContextMenuItem disabled={anyRunning} onClick={() => onRunSingleShot(shot.id)}>
        {shot.hasTake ? (
          <IconRefresh className="text-emerald-500" />
        ) : (
          <IconSparkles className="text-blue-500" />
        )}
        <span>{shot.hasTake ? '重新生成此镜' : '首次生成此镜'}</span>
      </ContextMenuItem>
      {onJumpAndPlayShot && (
        <ContextMenuItem onClick={() => onJumpAndPlayShot(shot.id)}>
          <IconPlayerPlay className="text-emerald-500" />
          <span>从此镜开头播放</span>
        </ContextMenuItem>
      )}
      <ContextMenuItem
        disabled={splitting}
        onClick={() => onSplitShot(shot.id, livePlayheadSecRef.current)}
      >
        <IconScissors className="text-[var(--studio-accent)]" />
        <span className="flex-1">剃刀拆分为两镜</span>
        <kbd className="font-mono text-[10px] opacity-60">Ctrl+B</kbd>
      </ContextMenuItem>
      {shot.hasTake &&
        onTrimShot &&
        ((shot.trimStartSec || 0) > 0.01 || (shot.trimEndSec || 0) > 0.01) && (
          <ContextMenuItem onClick={() => onTrimShot(shot.id, 0, 0)}>
            <IconArrowsMaximize className="text-amber-500" />
            <span>恢复原片完整时长</span>
          </ContextMenuItem>
        )}
      <ContextMenuItem onClick={() => onDuplicateShot(shot.id, idx)}>
        <IconCopy className="text-muted-foreground" />
        <span className="flex-1">复制此镜头</span>
        <kbd className="font-mono text-[10px] opacity-60">Ctrl+D</kbd>
      </ContextMenuItem>

      {onInsertShotAt && (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem onClick={() => onInsertShotAt(idx)}>
            <IconArrowLeft className="text-muted-foreground" />
            <span>在左侧插入镜头</span>
          </ContextMenuItem>
          <ContextMenuItem onClick={() => onInsertShotAt(idx + 1)}>
            <IconArrowRight className="text-muted-foreground" />
            <span>在右侧插入镜头</span>
          </ContextMenuItem>
        </>
      )}

      {shots.length > 1 && (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem disabled={idx === 0} onClick={() => onReorderShots(idx, idx - 1)}>
            <IconChevronLeft className="text-muted-foreground" />
            <span className="flex-1">向左移动</span>
            <kbd className="font-mono text-[10px] opacity-60">Alt+←</kbd>
          </ContextMenuItem>
          <ContextMenuItem
            disabled={idx === shots.length - 1}
            onClick={() => onReorderShots(idx, idx + 1)}
          >
            <IconChevronRight className="text-muted-foreground" />
            <span className="flex-1">向右移动</span>
            <kbd className="font-mono text-[10px] opacity-60">Alt+→</kbd>
          </ContextMenuItem>
        </>
      )}

      {idx > 0 && canUseContinuity && onToggleShotContinuity && (
        <ContextMenuItem onClick={() => onToggleShotContinuity(shot.id, !shot.continuityFromPrev)}>
          <IconLink className="text-blue-500" />
          <span>{shot.continuityFromPrev ? '改为直接硬切' : '开启承接上镜续拍'}</span>
        </ContextMenuItem>
      )}

      {onToggleShotMute && (
        <ContextMenuItem onClick={() => onToggleShotMute(shot.id)}>
          <IconVolumeOff className="text-muted-foreground" />
          <span>{shot.isMutedAudio ? '恢复此镜声音' : '静音此镜头'}</span>
        </ContextMenuItem>
      )}

      {shot.prompt && onCopyShotPrompt && (
        <ContextMenuItem onClick={() => onCopyShotPrompt(shot.id)}>
          <IconFileText className="text-muted-foreground" />
          <span>复制本镜提示词</span>
        </ContextMenuItem>
      )}

      {shot.canDownloadTake && onDownloadShotTake && (
        <ContextMenuItem onClick={() => onDownloadShotTake(shot.id)}>
          <IconDownload className="text-muted-foreground" />
          <span>下载当前成片</span>
        </ContextMenuItem>
      )}

      <ContextMenuSeparator />
      <ContextMenuItem
        variant="destructive"
        disabled={shots.length <= 1}
        onClick={() => onDeleteShot(shot.id)}
      >
        <IconTrash />
        <span className="flex-1">删除此镜头</span>
        <kbd className="font-mono text-[10px] opacity-60">Del</kbd>
      </ContextMenuItem>
    </ContextMenuContent>
  )

  const renderTrackContextMenu = () => (
    <ContextMenuContent className="w-52">
      <ContextMenuItem onClick={onAddShot}>
        <IconPlus className="text-blue-500" />
        <span>新增分镜</span>
      </ContextMenuItem>
      <ContextMenuItem onClick={() => handleScriptDialogChange(true)}>
        <IconFileText className="text-muted-foreground" />
        <span>剧本批量拆镜</span>
      </ContextMenuItem>
      {viewMode === 'timeline' && (
        <ContextMenuItem onClick={handleFitZoom}>
          <IconArrowsMaximize className="text-muted-foreground" />
          <span className="flex-1">适配全片宽度</span>
          <kbd className="font-mono text-[10px] opacity-60">0</kbd>
        </ContextMenuItem>
      )}
      {onCopyFullScript && (
        <ContextMenuItem onClick={onCopyFullScript}>
          <IconCopy className="text-muted-foreground" />
          <span>复制全片分镜脚本</span>
        </ContextMenuItem>
      )}
      {onResetLayout && (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem onClick={onResetLayout}>
            <IconLayout className="text-muted-foreground" />
            <span>重置面板布局</span>
          </ContextMenuItem>
        </>
      )}
    </ContextMenuContent>
  )

  return (
    <section
      style={{ height }}
      className="@container relative flex shrink-0 flex-col overflow-hidden bg-[var(--studio-surface)]"
    >
      {/* 顶栏：容器自适应 NLE 走带控制条（严格单行不折行） */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 overflow-hidden border-b border-[var(--studio-border)] px-3">
        {/* 左：轨道栏折叠（最左侧）+ 视图切换 + 挑镜 + 零重渲染时间码 */}
        <div className="flex min-w-0 shrink-0 items-center gap-1.5">
          {viewMode === 'timeline' && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant={headerCollapsed ? 'ghost' : 'secondary'}
                  size="icon-sm"
                  className="shrink-0"
                  onClick={() => setHeaderCollapsed((v) => !v)}
                >
                  {headerCollapsed ? (
                    <IconLayoutSidebarLeftExpand />
                  ) : (
                    <IconLayoutSidebarLeftCollapse />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {headerCollapsed ? '展开左侧轨道信息栏' : '折叠左侧轨道信息栏'}
              </TooltipContent>
            </Tooltip>
          )}

          <div className="inline-flex shrink-0 items-center rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)] p-0.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={() => setViewMode('timeline')}
                  className={cn(
                    'inline-flex h-7.5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-xs font-semibold transition cursor-pointer',
                    viewMode === 'timeline'
                      ? 'bg-[var(--studio-surface)] text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  <IconTimeline className="size-4 shrink-0" />
                  <span className="hidden @[880px]:inline">时间轴</span>
                </button>
              </TooltipTrigger>
              <TooltipContent>多轨比例时间轴</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={() => setViewMode('storyboard')}
                  className={cn(
                    'inline-flex h-7.5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-xs font-semibold transition cursor-pointer',
                    viewMode === 'storyboard'
                      ? 'bg-[var(--studio-surface)] text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  <IconLayoutGrid className="size-4 shrink-0" />
                  <span className="hidden @[880px]:inline">故事板</span>
                </button>
              </TooltipTrigger>
              <TooltipContent>故事板分镜卡片</TooltipContent>
            </Tooltip>
          </div>

          {runSelectToggleable && shots.length > 1 && onToggleRunSelect && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant={runSelectEnabled ? 'accent' : 'ghost'}
                  size="xs"
                  className="shrink-0 whitespace-nowrap rounded-lg"
                  onClick={() => onToggleRunSelect(!runSelectEnabled)}
                >
                  <IconCheck />
                  <span className="hidden @[1120px]:inline">挑镜</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent>挑镜生成：开启后可勾选只生成部分镜头</TooltipContent>
            </Tooltip>
          )}

          {runSelectToggleable && runSelectEnabled && onSelectAllForRun && (
            <label className="inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap text-xs text-muted-foreground">
              <Checkbox
                checked={allSelectedForRun}
                onCheckedChange={(checked) => onSelectAllForRun(Boolean(checked))}
              />
              <span className="hidden @[1180px]:inline">全选</span>
            </label>
          )}

          <span className="ml-0.5 shrink-0 whitespace-nowrap font-mono text-[13px] font-semibold tabular-nums text-foreground">
            <span ref={timecodeTextRef}>
              {formatTimecode(
                playheadBus ? playheadBus.get().currentSec : propCurrentSec,
                fps
              )}
            </span>
            <span className="hidden @[620px]:inline font-normal text-muted-foreground">
              {' / '}
              {formatTimecode(playback.totalSec, fps)}
            </span>
          </span>

          <span className="hidden @[1060px]:inline shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground">
            {shots.length} 镜 · 出片 {renderedCount}
            {totalAudioClips > 0 ? ` · ${totalAudioClips} 段音频` : ''}
          </span>
        </div>

        {/* 中：核心走带控制 */}
        <div className="flex shrink-0 items-center gap-0.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="hidden @[520px]:inline-flex shrink-0"
                onClick={() => onJumpShot(-1)}
              >
                <IconPlayerSkipBack />
              </Button>
            </TooltipTrigger>
            <TooltipContent>上一镜 (Shift+← / [)</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="hidden @[700px]:inline-flex shrink-0"
                onClick={() => onStepFrame(-1)}
              >
                <IconChevronLeft />
              </Button>
            </TooltipTrigger>
            <TooltipContent>上一帧 (←)</TooltipContent>
          </Tooltip>

          <Button
            variant="default"
            size="icon"
            className="mx-0.5 shrink-0 rounded-full"
            onClick={onTogglePlay}
            title="播放 / 暂停 (Space / K)"
          >
            {playback.isPlaying ? (
              <IconPlayerPause className="fill-current" />
            ) : (
              <IconPlayerPlay className="ml-0.5 fill-current" />
            )}
          </Button>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="hidden @[700px]:inline-flex shrink-0"
                onClick={() => onStepFrame(1)}
              >
                <IconChevronRight />
              </Button>
            </TooltipTrigger>
            <TooltipContent>下一帧 (→)</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="hidden @[520px]:inline-flex shrink-0"
                onClick={() => onJumpShot(1)}
              >
                <IconPlayerSkipForward />
              </Button>
            </TooltipTrigger>
            <TooltipContent>下一镜 (Shift+→ / ])</TooltipContent>
          </Tooltip>

          <div className="mx-1 hidden h-4.5 w-px shrink-0 bg-[var(--studio-border)] @[560px]:block" />

          <Popover>
            <PopoverTrigger asChild>
              <Button variant="ghost" size="icon-sm" className="shrink-0" title="审片主音量 (M 静音)">
                {playback.muted || playback.volume === 0 ? <IconVolumeOff /> : <IconVolume />}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="flex w-48 items-center gap-2.5 p-3">
              <Button variant="ghost" size="icon-xs" onClick={onToggleMute}>
                {playback.muted ? <IconVolumeOff /> : <IconVolume />}
              </Button>
              <Slider
                min={0}
                max={1}
                step={0.05}
                value={[playback.muted ? 0 : playback.volume]}
                onValueChange={([v]) => onSetVolume(v)}
                className="flex-1"
              />
              <span className="w-8 font-mono text-xs tabular-nums text-muted-foreground">
                {Math.round((playback.muted ? 0 : playback.volume) * 100)}%
              </span>
            </PopoverContent>
          </Popover>

          <div className="hidden shrink-0 items-center gap-1 @[920px]:flex">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant={playback.loopEnabled ? 'secondary' : 'ghost'}
                  size="icon-sm"
                  className={cn('shrink-0', playback.loopEnabled && 'text-[var(--studio-accent)]')}
                  onClick={onToggleLoop}
                >
                  <IconRepeat />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {playback.loopEnabled ? '循环播放：开 (L)' : '循环播放：关 (L)'}
              </TooltipContent>
            </Tooltip>
            <button
              type="button"
              onClick={onCycleSpeed}
              title="切换播放倍速"
              className="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg px-2 font-mono text-xs font-semibold tabular-nums text-muted-foreground hover:bg-[var(--studio-surface-2)] hover:text-foreground cursor-pointer"
            >
              {playback.playbackRate}x
            </button>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="shrink-0"
                  onClick={onToggleFullscreen}
                >
                  {playback.isFullscreen ? <IconMinimize /> : <IconMaximize />}
                </Button>
              </TooltipTrigger>
              <TooltipContent>{playback.isFullscreen ? '退出全屏 (F)' : '全屏审片 (F)'}</TooltipContent>
            </Tooltip>
          </div>

          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="inline-flex shrink-0 @[920px]:hidden"
                title="更多播放选项"
              >
                <IconAdjustmentsHorizontal />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="center" className="flex w-60 flex-col gap-3 p-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-foreground">播放倍速</span>
                <button
                  type="button"
                  onClick={onCycleSpeed}
                  className="rounded-lg border border-[var(--studio-border)] bg-[var(--studio-surface-2)] px-2.5 py-1 font-mono font-semibold text-foreground hover:bg-[var(--studio-surface-3)] cursor-pointer"
                >
                  {playback.playbackRate}x
                </button>
              </div>
              <div className="flex items-center justify-between">
                <span className="font-semibold text-foreground">循环播放</span>
                <Button
                  variant={playback.loopEnabled ? 'accent' : 'secondary'}
                  size="sm"
                  className="h-7 px-2.5 text-xs"
                  onClick={onToggleLoop}
                >
                  <IconRepeat className="size-3.5" />
                  {playback.loopEnabled ? '已开启' : '已关闭'}
                </Button>
              </div>
              <div className="grid grid-cols-3 gap-1.5 border-t border-[var(--studio-border)] pt-1">
                <Button variant="secondary" size="sm" className="h-7.5 px-2 text-xs" onClick={() => onStepFrame(-1)}>
                  <IconChevronLeft className="size-3.5" />
                  上帧
                </Button>
                <Button variant="secondary" size="sm" className="h-7.5 px-2 text-xs" onClick={() => onStepFrame(1)}>
                  下帧
                  <IconChevronRight className="size-3.5" />
                </Button>
                <Button variant="secondary" size="sm" className="h-7.5 px-2 text-xs" onClick={onToggleFullscreen}>
                  {playback.isFullscreen ? <IconMinimize className="size-3.5" /> : <IconMaximize className="size-3.5" />}
                  全屏
                </Button>
              </div>
            </PopoverContent>
          </Popover>
        </div>

        {/* 右：编辑、缩放、快捷键说明与新增分镜 */}
        <div className="flex shrink-0 items-center gap-1.5">
          <div className="hidden shrink-0 items-center gap-1.5 @[840px]:flex">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  disabled={splitting}
                  className="shrink-0"
                  onClick={handleSmartRazor}
                >
                  {splitting ? <IconLoader2 className="animate-spin" /> : <IconScissors />}
                </Button>
              </TooltipTrigger>
              <TooltipContent>剃刀切分 (Ctrl+B / B / C)</TooltipContent>
            </Tooltip>

            {viewMode === 'timeline' && (
              <div className="inline-flex shrink-0 items-center rounded-lg border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/60 p-0.5">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  onClick={() => impulseSmoothZoom(1 / 1.38)}
                  title="缩小时间轴 (- / Ctrl+滚轮)"
                >
                  <IconZoomOut />
                </Button>
                <Button variant="ghost" size="icon-xs" onClick={handleFitZoom} title="适配全片宽度 (0)">
                  <IconArrowsMaximize />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  onClick={() => impulseSmoothZoom(1.38)}
                  title="放大时间轴 (+ / Ctrl+滚轮)"
                >
                  <IconZoomIn />
                </Button>
              </div>
            )}

            <Button
              variant="ghost"
              size="sm"
              className="shrink-0 whitespace-nowrap"
              onClick={() => handleScriptDialogChange(true)}
            >
              <IconFileText />
              <span className="hidden @[1080px]:inline">剧本拆镜</span>
            </Button>

            {shortcutsEnabled && (
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="ghost" size="icon-sm" className="shrink-0" title="轨道快捷键说明">
                    <IconKeyboard />
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-76 p-3.5">
                  <div className="mb-2.5 flex items-center justify-between">
                    <span className="text-[13px] font-semibold text-foreground">轨道快捷键</span>
                  </div>
                  <div className="flex flex-col gap-1.5 text-xs">
                    {SHORTCUT_ITEMS.map((item) => (
                      <div key={item.keys} className="flex items-center justify-between gap-2">
                        <span className="text-muted-foreground">{item.desc}</span>
                        <kbd className="shrink-0 rounded border border-[var(--studio-border)] bg-[var(--studio-surface-2)] px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-foreground">
                          {item.keys}
                        </kbd>
                      </div>
                    ))}
                  </div>
                </PopoverContent>
              </Popover>
            )}
          </div>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="inline-flex shrink-0 @[840px]:hidden"
                title="更多轨道工具"
              >
                <IconDots />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem disabled={splitting} onClick={handleSmartRazor}>
                <IconScissors className="text-[var(--studio-accent)]" />
                <span className="flex-1">剃刀切分（播放头处）</span>
                <kbd className="font-mono text-[10px] opacity-60">Ctrl+B</kbd>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={handleSmartDuplicate}>
                <IconCopy className="text-muted-foreground" />
                <span className="flex-1">复制当前选中片段</span>
                <kbd className="font-mono text-[10px] opacity-60">Ctrl+D</kbd>
              </DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onClick={handleSmartDelete}>
                <IconTrash />
                <span className="flex-1">删除当前选中片段</span>
                <kbd className="font-mono text-[10px] opacity-60">Del</kbd>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => handleScriptDialogChange(true)}>
                <IconFileText className="text-muted-foreground" />
                <span>剧本批量拆镜</span>
              </DropdownMenuItem>
              {onImportAudioFilesToTrack && (
                <DropdownMenuItem onClick={() => onImportAudioFilesToTrack()}>
                  <IconMusic className="text-amber-500" />
                  <span>导入音效或配乐…</span>
                </DropdownMenuItem>
              )}
              {viewMode === 'timeline' && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => impulseSmoothZoom(1.38)}>
                    <IconZoomIn className="text-muted-foreground" />
                    <span className="flex-1">放大时间轴</span>
                    <kbd className="font-mono text-[10px] opacity-60">+</kbd>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => impulseSmoothZoom(1 / 1.38)}>
                    <IconZoomOut className="text-muted-foreground" />
                    <span className="flex-1">缩小时间轴</span>
                    <kbd className="font-mono text-[10px] opacity-60">-</kbd>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={handleFitZoom}>
                    <IconArrowsMaximize className="text-muted-foreground" />
                    <span className="flex-1">适配全片宽度</span>
                    <kbd className="font-mono text-[10px] opacity-60">0</kbd>
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          <Button
            variant="secondary"
            size="sm"
            className="shrink-0 whitespace-nowrap"
            onClick={onAddShot}
            title="新增分镜"
          >
            <IconPlus />
            <span className="hidden @[580px]:inline">新增分镜</span>
          </Button>
        </div>
      </div>

      {/* 视图 A：专业多轨 NLE 时间轴 */}
      {viewMode === 'timeline' ? (
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <div
              onDragOver={handleExternalDragOver}
              onDragLeave={handleExternalDragLeave}
              onDrop={handleExternalDrop}
              className={cn(
                'relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--studio-surface-2)]/25 transition-colors',
                isExternalFileDrag && 'bg-blue-500/8 ring-2 ring-inset ring-blue-500/50'
              )}
            >
              {isExternalFileDrag && (
                <div className="pointer-events-none absolute inset-2 z-50 flex items-center justify-center rounded-xl border-2 border-dashed border-blue-500 bg-blue-500/12 text-sm font-semibold text-blue-600 backdrop-blur-[1px] dark:text-blue-300">
                  松手拖入轨道：图片将新增图生分镜，视频将新增视频重绘分镜
                </div>
              )}

              <div
                ref={scrollRef}
                onScroll={handleTimelineScroll}
                onPointerDown={(e) => {
                  if (e.button === 1) {
                    e.preventDefault()
                    startHandPan(e)
                    return
                  }
                  if (e.target === e.currentTarget) stopPanAnim()
                }}
                className={cn(
                  'relative flex-1 overflow-auto select-none',
                  handPanning && 'cursor-grabbing'
                )}
              >
                <div
                  style={{ width: headerW + timelineLaneWidthPx, minHeight: '100%' }}
                  className="relative flex flex-col"
                >
                  {/* 1. 顶部吸顶时间标尺行（Canvas 仅绘刻度，播放头交由下方统一 DOM 节点，物理 0 错位） */}
                  <div className="sticky top-0 z-40 h-[30px] shrink-0 border-b border-[var(--studio-border)] bg-[var(--studio-surface)]">
                    <div
                      style={{ width: containerWidth }}
                      className="sticky left-0 h-full overflow-hidden"
                    >
                      <TimelineRulerCanvas
                        ref={rulerRef}
                        viewportWidth={containerWidth}
                        headerOffsetPx={headerW}
                        pxPerSec={pxPerSec}
                        fps={fps}
                        playheadSec={0}
                        showPlayhead={false}
                        getScrollLeft={getLiveScrollLeft}
                        scrollContainerRef={scrollRef}
                        contentEndSec={effectiveRulerEndSec}
                        onScrubStart={() => {
                          stopPanAnim()
                          isScrubbingRef.current = true
                        }}
                        onScrubSec={handleScrubToSec}
                        onScrubEnd={() => {
                          isScrubbingRef.current = false
                          onScrubEnd?.()
                        }}
                        onHoverChange={handleRulerHover}
                      />
                      {/* 零重渲染悬停时间码浮标 */}
                      <span
                        ref={hoverBadgeRef}
                        style={{ opacity: 0 }}
                        className="pointer-events-none absolute left-0 top-0.5 rounded bg-[var(--studio-primary)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--studio-primary-ink)] shadow transition-opacity duration-75 will-change-transform"
                      />
                    </div>

                    {/* 左侧轨道栏顶角（非 sticky：随轨道一同向左滚出视野，也可一键折叠） */}
                    {!headerCollapsed && (
                      <div
                        style={{ width: headerW }}
                        className="absolute bottom-0 left-0 top-0 z-20 flex items-center justify-between border-r border-[var(--studio-border)] bg-[var(--studio-surface)] px-2 text-[11px] text-muted-foreground"
                      >
                        <span className="font-mono font-semibold tabular-nums">
                          {fps}fps ·{' '}
                          {pxPerSec >= 320
                            ? '逐帧'
                            : `${Math.round((pxPerSec / DEFAULT_PPS) * 100)}%`}
                        </span>
                        <button
                          type="button"
                          onClick={() => setHeaderCollapsed(true)}
                          title="折叠左侧轨道信息栏"
                          className="flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-[var(--studio-surface-2)] hover:text-foreground cursor-pointer"
                        >
                          <IconLayoutSidebarLeftCollapse className="size-3.5" />
                        </button>
                      </div>
                    )}
                  </div>

                  {/* 唯一统一播放头（盾形可拖拽顶标 + 贯穿全高竖线共享同一 GPU transform 锚点，绝不错位） */}
                  <div
                    ref={playheadElRef}
                    style={{
                      transform: `translate3d(${Math.floor(headerW + livePlayheadSecRef.current * pxPerSec) + 0.5}px, 0, 0)`
                    }}
                    className="pointer-events-none absolute bottom-0 left-0 top-0 z-50 will-change-transform"
                  >
                    <div
                      onPointerDown={startPlayheadHandleDrag}
                      title="拖动播放头浏览画面"
                      className="pointer-events-auto sticky top-0 -ml-[7px] flex h-[30px] w-[14px] cursor-ew-resize flex-col items-center"
                    >
                      <svg
                        width="14"
                        height="15"
                        viewBox="0 0 14 15"
                        className="shrink-0 drop-shadow-[0_1px_2px_rgba(0,0,0,0.38)]"
                      >
                        <path
                          d="M1.2 1.4C1.2 0.63 1.83 0 2.6 0H11.4C12.17 0 12.8 0.63 12.8 1.4V8.1C12.8 8.62 12.55 9.1 12.13 9.4L7 14.4L1.87 9.4C1.45 9.1 1.2 8.62 1.2 8.1V1.4Z"
                          fill="var(--studio-accent)"
                        />
                        <rect
                          x="6.25"
                          y="2.4"
                          width="1.5"
                          height="5.2"
                          rx="0.75"
                          fill="white"
                          fillOpacity="0.88"
                        />
                      </svg>
                    </div>
                    <div className="pointer-events-none absolute bottom-0 left-[-0.75px] top-[12px] w-[1.5px] bg-[var(--studio-accent)] shadow-[0_0_6px_rgba(37,99,235,0.5)]" />
                  </div>

                  {/* 拖拽磁性吸附对齐参考线 */}
                  {snapGuideSec !== null && (
                    <div
                      style={{ left: Math.floor(headerW + snapGuideSec * pxPerSec) + 0.5 }}
                      className="pointer-events-none absolute bottom-0 top-[30px] z-20 w-px border-l border-dashed border-amber-500"
                    />
                  )}

                  {/* 2. V1 主视频轨道（112px 视觉主轨，干净无冗余底部进度条） */}
                  <div className="flex h-[112px] shrink-0 border-b border-[var(--studio-border)]">
                    {!headerCollapsed && (
                      <div
                        style={{ width: headerW }}
                        className="flex shrink-0 flex-col justify-between border-r border-[var(--studio-border)] bg-[var(--studio-surface)] px-2.5 py-2.5"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span className="inline-flex h-5 shrink-0 items-center justify-center rounded-md border border-blue-500/35 bg-blue-500/12 px-1.5 font-mono text-[10.5px] font-bold text-[var(--studio-accent)]">
                              V1
                            </span>
                            <span className="truncate text-xs font-semibold text-foreground">
                              主画面
                            </span>
                          </div>
                          <IconMovie className="size-3.5 shrink-0 text-muted-foreground opacity-70" />
                        </div>

                        <div className="text-[11px] tabular-nums text-muted-foreground">
                          {shots.length} 镜 · {videoLayout.totalSec.toFixed(1)}s
                        </div>

                        {onToggleVideoTrackMute && onChangeVideoTrackVolume ? (
                          <div className="flex items-center justify-between gap-1">
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <button
                                  type="button"
                                  onClick={onToggleVideoTrackMute}
                                  className={cn(
                                    'inline-flex h-6 items-center gap-1 rounded-md border px-1.5 text-[11px] font-medium transition cursor-pointer',
                                    videoTrackMuted
                                      ? 'border-rose-500/40 bg-rose-500/12 text-rose-600 dark:text-rose-400'
                                      : 'border-[var(--studio-border)] bg-[var(--studio-surface-2)] text-muted-foreground hover:text-foreground'
                                  )}
                                >
                                  {videoTrackMuted ? (
                                    <IconVolumeOff className="size-3.5" />
                                  ) : (
                                    <IconVolume className="size-3.5" />
                                  )}
                                  <span>{videoTrackMuted ? '静音' : '原音'}</span>
                                </button>
                              </TooltipTrigger>
                              <TooltipContent>
                                {videoTrackMuted
                                  ? '已静音 V1 视频自带声音（点击恢复）'
                                  : '静音 V1 视频自带声音，仅保留下方独立音轨'}
                              </TooltipContent>
                            </Tooltip>

                            <Popover>
                              <PopoverTrigger asChild>
                                <button
                                  type="button"
                                  title="调整主视频自带音量"
                                  className="rounded-md px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground hover:bg-[var(--studio-surface-2)] hover:text-foreground cursor-pointer"
                                >
                                  {Math.round((videoTrackVolume ?? 1) * 100)}%
                                </button>
                              </PopoverTrigger>
                              <PopoverContent side="right" className="flex w-52 flex-col gap-2 p-3 text-xs">
                                <div className="flex justify-between font-medium">
                                  <span>V1 主画面音量</span>
                                  <span className="font-mono tabular-nums">
                                    {Math.round((videoTrackVolume ?? 1) * 100)}%
                                  </span>
                                </div>
                                <Slider
                                  min={0}
                                  max={2}
                                  step={0.05}
                                  value={[videoTrackVolume ?? 1]}
                                  onValueChange={([v]) => onChangeVideoTrackVolume(Number(v.toFixed(2)))}
                                />
                              </PopoverContent>
                            </Popover>
                          </div>
                        ) : (
                          <div className="text-[10.5px] tabular-nums text-muted-foreground/80">
                            出片 {renderedCount}/{shots.length}
                          </div>
                        )}
                      </div>
                    )}

                    {/* V1 线性视频内容轨（空白处左键拖动 1:1 抓手平移） */}
                    <div
                      ref={v1LaneRef}
                      onPointerDown={(e) => {
                        if (e.button === 0 && e.target === e.currentTarget) {
                          setSelectedAudio(null)
                          startHandPan(e)
                        }
                      }}
                      className="relative flex-1 cursor-grab bg-[var(--studio-surface-2)]/18 active:cursor-grabbing"
                    >
                      {videoLayout.items.map((seg) => {
                        const { shot, index: idx, startSec, leftPx, widthPx, durSec } = seg
                        const isActive = shot.id === activeShotId
                        const isDraggingThis = draggingClip?.shotId === shot.id
                        const isTrimmingThis = trimmingShot?.shotId === shot.id
                        const effTrimStart = isTrimmingThis
                          ? trimmingShot.trimStartSec
                          : Number(shot.trimStartSec) || 0
                        const effTrimEnd = isTrimmingThis
                          ? trimmingShot.trimEndSec
                          : Number(shot.trimEndSec) || 0
                        const effVisibleDur = isTrimmingThis ? trimmingShot.visibleDur : durSec
                        const effSourceDur = isTrimmingThis
                          ? trimmingShot.sourceDur
                          : Number(shot.sourceDurationSec) || durSec
                        const isLeftTrimDrag = isTrimmingThis && trimmingShot.edge === 'left'
                        const isInwardLeftTrim =
                          isLeftTrimDrag && trimmingShot.visibleDur < trimmingShot.origVisibleDur
                        const visualLeftPx = isInwardLeftTrim
                          ? leftPx + (trimmingShot.origVisibleDur - trimmingShot.visibleDur) * pxPerSec
                          : leftPx
                        const visualWidthPx = isInwardLeftTrim
                          ? Math.max(16, trimmingShot.visibleDur * pxPerSec)
                          : widthPx
                        const canTrimTake = Boolean(shot.hasTake && onTrimShot)
                        const hasTrimmedStart = canTrimTake && effTrimStart > 0.01
                        const hasTrimmedEnd = canTrimTake && effTrimEnd > 0.01

                        return (
                          <React.Fragment key={shot.id}>
                            {/* 向内裁左边缘时显示原槽位淡色虚线残影，直观表达可拉回区域 */}
                            {isLeftTrimDrag && trimmingShot.visibleDur < trimmingShot.origVisibleDur && (
                              <div
                                style={{
                                  left: leftPx + 1,
                                  width: Math.max(
                                    0,
                                    (trimmingShot.origVisibleDur - trimmingShot.visibleDur) * pxPerSec - 2
                                  )
                                }}
                                className="pointer-events-none absolute bottom-2 top-2 z-5 rounded-l-xl border border-dashed border-amber-400/60 bg-amber-500/10"
                              />
                            )}
                            <ContextMenu>
                              <ContextMenuTrigger asChild>
                                <div
                                  style={{
                                    left: visualLeftPx + 1,
                                    width: Math.max(14, visualWidthPx - 2)
                                  }}
                                  onPointerDown={(e) => startShotClipDrag(e, shot, idx, leftPx, widthPx)}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    if (suppressShotClickRef.current) return
                                    setSelectedAudio(null)
                                    onSelectShot(shot.id)
                                  }}
                                  onDoubleClick={(e) => {
                                    e.stopPropagation()
                                    onSelectShot(shot.id)
                                    onJumpAndPlayShot?.(shot.id)
                                  }}
                                  className={cn(
                                    'group absolute bottom-2 top-2 overflow-hidden rounded-xl border bg-[#141518] transition-[box-shadow,opacity,border-color]',
                                    shots.length > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer',
                                    isTrimmingThis ? 'z-30 border-amber-400 ring-2 ring-amber-400/45 shadow-lg' : 'z-10',
                                    !isTrimmingThis &&
                                      !isDraggingThis &&
                                      (isActive
                                        ? 'border-[var(--studio-accent)] ring-2 ring-blue-500/25 shadow-md'
                                        : 'border-[var(--studio-border-strong)] hover:border-[var(--studio-accent)]/60'),
                                    isDraggingThis && 'border-dashed border-blue-400/70 opacity-30'
                                  )}
                                >

                                  {shot.thumbUrl ? (
                                    <TimelineClipThumb
                                      src={shot.thumbUrl}
                                      alt={shot.title}
                                      loadedOpacityClass="opacity-88"
                                      mediaLoading={Boolean(shot.isMediaLoading)}
                                      suppressSpinner={shot.isRunning}
                                    />
                                  ) : (
                                    <>
                                      <div className="absolute inset-0 flex items-center justify-center px-3 text-center text-xs text-white/45 line-clamp-2">
                                        {widthPx >= 64 ? shot.prompt || '待生成画面' : ''}
                                      </div>
                                      {shot.isMediaLoading && !shot.isRunning && (
                                        <div
                                          data-clip-loading="true"
                                          className="pointer-events-none absolute inset-0 z-15 flex items-center justify-center bg-black/32"
                                        >
                                          <span className="flex size-7 items-center justify-center rounded-full border border-white/15 bg-black/62 text-white shadow backdrop-blur-xs">
                                            <IconLoader2 className="size-4 animate-spin" />
                                          </span>
                                        </div>
                                      )}
                                    </>
                                  )}

                                  <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/65 via-transparent to-black/75" />

                                  {/* 顶部信息 */}
                                  <div
                                    onClick={(e) => e.stopPropagation()}
                                    className="absolute left-2 right-8 top-2 z-10 flex items-center gap-1.5 text-xs font-semibold text-white"
                                  >
                                    {showRunSelectCheckboxes && widthPx >= 56 && (
                                      <Checkbox
                                        checked={shot.selectedForRun}
                                        onCheckedChange={(checked) =>
                                          onToggleShotRunSelect(shot.id, Boolean(checked))
                                        }
                                        className="size-3.5 shrink-0 border-white/50 bg-black/40"
                                      />
                                    )}
                                    <span className="truncate">
                                      #{String(idx + 1).padStart(2, '0')}
                                      {widthPx >= 95 ? ` ${shot.title}` : ''}
                                    </span>
                                    {widthPx >= 175 && (
                                      <span className="shrink-0 rounded bg-white/15 px-1.5 py-0.5 text-[10.5px] font-medium">
                                        {shot.modeLabel}
                                      </span>
                                    )}
                                  </div>

                                  {/* 右上单镜快捷生成 */}
                                  {!shot.isRunning && widthPx >= 72 && (
                                    <button
                                      type="button"
                                      disabled={anyRunning}
                                      title={shot.hasTake ? '重新生成此镜头' : '生成此镜头'}
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        onRunSingleShot(shot.id)
                                      }}
                                      className={cn(
                                        'absolute right-2 top-2 z-20 flex size-6.5 items-center justify-center rounded-full text-white opacity-0 shadow transition group-hover:opacity-100 disabled:pointer-events-none cursor-pointer',
                                        shot.hasTake
                                          ? 'bg-black/80 hover:bg-emerald-600'
                                          : 'bg-blue-600 hover:bg-blue-500'
                                      )}
                                    >
                                      {shot.hasTake ? (
                                        <IconRefresh className="size-3.5" />
                                      ) : (
                                        <IconSparkles className="size-3.5" />
                                      )}
                                    </button>
                                  )}

                                  {/* 渲染中蒙层 */}
                                  {shot.isRunning && (
                                    <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-1 bg-black/65 text-white">
                                      <IconLoader2 className="size-5 animate-spin text-blue-400" />
                                      <span className="font-mono text-xs font-semibold text-blue-200">
                                        {shot.runningLabel || `${shot.runningProgress ?? 0}%`}
                                      </span>
                                    </div>
                                  )}

                                  {/* 底部状态 + 星标/静音微标 + 时长 */}
                                  {widthPx >= 52 && (
                                    <div className="absolute bottom-1.5 left-2 right-2.5 z-10 flex items-center justify-between gap-1 text-xs text-white/95">
                                      <span className="inline-flex min-w-0 items-center gap-1.5">
                                        <span
                                          className={cn(
                                            'size-2 shrink-0 rounded-full',
                                            shot.isRunning
                                              ? 'animate-pulse bg-blue-400'
                                              : shot.takeStage === 'draft'
                                                ? 'bg-amber-400'
                                                : shot.hasTake
                                                  ? 'bg-emerald-400'
                                                  : 'bg-slate-400'
                                          )}
                                        />
                                        {widthPx >= 105 && (
                                          <span className="truncate">
                                            {shot.hasTake
                                              ? `已出片${shot.takesCount > 1 ? `(${shot.takesCount})` : ''}`
                                              : '未生成'}
                                          </span>
                                        )}
                                        {shot.starred && (
                                          <IconStarFilled className="size-3 shrink-0 text-amber-400" />
                                        )}
                                        {shot.isMutedAudio && (
                                          <span title="本镜静音生成" className="inline-flex shrink-0">
                                            <IconVolumeOff className="size-3.5 text-white/70" />
                                          </span>
                                        )}
                                        {shot.sourceRangeLabel && widthPx >= 165 && (
                                          <span className="shrink-0 rounded bg-black/55 px-1 font-mono text-[10px] text-white/80">
                                            {shot.sourceRangeLabel}
                                          </span>
                                        )}
                                      </span>
                                      <span className="inline-flex shrink-0 items-center gap-1 font-mono font-semibold tabular-nums">
                                        {(hasTrimmedStart || hasTrimmedEnd) && visualWidthPx >= 95 && (
                                          <span
                                            title={`已裁剪：入点 ${effTrimStart.toFixed(2)}s · 出点 ${(effSourceDur - effTrimEnd).toFixed(2)}s / 原片 ${effSourceDur.toFixed(1)}s`}
                                            className="rounded bg-amber-500/85 px-1 py-0.2 text-[9.5px] font-bold text-zinc-950"
                                          >
                                            裁
                                          </span>
                                        )}
                                        <span>{effVisibleDur.toFixed(1)}s</span>
                                      </span>
                                    </div>
                                  )}

                                  {/* 已出片镜头：首尾双向非破坏性裁剪手柄（向内裁剪，向外可拉回至原片长度） */}
                                  {canTrimTake && (
                                    <>
                                      <div
                                        onPointerDown={(e) => startShotTrim(e, shot, startSec, 'left')}
                                        onDoubleClick={(e) => {
                                          e.stopPropagation()
                                          if (effTrimStart > 0.01) {
                                            onTrimShot?.(shot.id, 0, effTrimEnd)
                                          }
                                        }}
                                        title={
                                          hasTrimmedStart
                                            ? `向左拉回开头 / 向右继续裁剪（已裁开头 ${effTrimStart.toFixed(2)}s，双击复原开头）`
                                            : '向右拖动裁剪视频开头（可随时拉回，按住 Alt 关闭吸附）'
                                        }
                                        className={cn(
                                          'absolute inset-y-0 left-0 z-25 flex w-3 cursor-ew-resize items-center justify-center transition-colors hover:bg-amber-400/45',
                                          hasTrimmedStart && 'border-l-2 border-amber-400'
                                        )}
                                      >
                                        <span
                                          className={cn(
                                            'h-8 w-[3px] rounded-full shadow transition',
                                            hasTrimmedStart
                                              ? 'bg-amber-300 opacity-85 group-hover:opacity-100'
                                              : 'bg-white/80 opacity-0 group-hover:opacity-100'
                                          )}
                                        />
                                      </div>

                                      <div
                                        onPointerDown={(e) => startShotTrim(e, shot, startSec, 'right')}
                                        onDoubleClick={(e) => {
                                          e.stopPropagation()
                                          if (effTrimEnd > 0.01) {
                                            onTrimShot?.(shot.id, effTrimStart, 0)
                                          }
                                        }}
                                        title={
                                          hasTrimmedEnd
                                            ? `向右拉回结尾 / 向左继续裁剪（已裁结尾 ${effTrimEnd.toFixed(2)}s，双击复原结尾）`
                                            : '向左拖动裁剪视频结尾（可随时拉回，按住 Alt 关闭吸附）'
                                        }
                                        className={cn(
                                          'absolute inset-y-0 right-0 z-25 flex w-3 cursor-ew-resize items-center justify-center transition-colors hover:bg-amber-400/45',
                                          hasTrimmedEnd && 'border-r-2 border-amber-400'
                                        )}
                                      >
                                        <span
                                          className={cn(
                                            'h-8 w-[3px] rounded-full shadow transition',
                                            hasTrimmedEnd
                                              ? 'bg-amber-300 opacity-85 group-hover:opacity-100'
                                              : 'bg-white/80 opacity-0 group-hover:opacity-100'
                                          )}
                                        />
                                      </div>
                                    </>
                                  )}

                                  {/* 未出片镜头：右边缘拖拽改计划时长 */}
                                  {!canTrimTake && (shot.durationResizable ?? !shot.hasTake) && (
                                    <div
                                      onPointerDown={(e) => startShotEdgeResize(e, shot)}
                                      title="左右拖动调整镜头时长（按住 Shift 支持 0.1s 精调）"
                                      className="absolute inset-y-0 right-0 z-20 flex w-2.5 cursor-ew-resize items-center justify-center hover:bg-blue-500/45"
                                    >
                                      <span className="h-7 w-[3px] rounded-full bg-white/55 opacity-0 transition group-hover:opacity-100" />
                                    </div>
                                  )}

                                  {isTrimmingThis && (
                                    <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-black/58 px-1">
                                      <span className="truncate rounded-full border border-amber-400/50 bg-zinc-950/92 px-2.5 py-1 font-mono text-[11px] font-bold text-amber-200 shadow-lg">
                                        {trimmingShot.edge === 'left'
                                          ? `入点 ${effTrimStart.toFixed(2)}s · ${effVisibleDur.toFixed(2)}s / ${effSourceDur.toFixed(1)}s`
                                          : `出点 ${(effSourceDur - effTrimEnd).toFixed(2)}s · ${effVisibleDur.toFixed(2)}s / ${effSourceDur.toFixed(1)}s`}
                                      </span>
                                    </div>
                                  )}

                                  {resizingDur?.shotId === shot.id && (
                                    <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-black/55">
                                      <span className="rounded-full bg-blue-600 px-3 py-1 font-mono text-xs font-bold text-white shadow-lg">
                                        {durSec.toFixed(1)}s · {snapMinimaxFrames(durSec, fps)}f
                                      </span>
                                    </div>
                                  )}
                                </div>
                              </ContextMenuTrigger>

                              {renderShotContextMenu(shot, idx)}
                            </ContextMenu>

                            {/* 镜头切缝衔接点 */}
                            {idx > 0 && canUseContinuity && onToggleShotContinuity && (
                              <div
                                style={{ left: leftPx }}
                                className="absolute top-1/2 z-15 -translate-x-1/2 -translate-y-1/2"
                              >
                                <Popover>
                                  <PopoverTrigger asChild>
                                    <button
                                      type="button"
                                      onClick={(e) => e.stopPropagation()}
                                      title={
                                        shot.continuityFromPrev
                                          ? '承接上镜续拍（点击调节）'
                                          : '直接硬切（点击开启续拍）'
                                      }
                                      className={cn(
                                        'flex size-6 items-center justify-center rounded-full border shadow-sm transition cursor-pointer',
                                        shot.continuityFromPrev
                                          ? 'border-blue-500 bg-blue-600 text-white'
                                          : 'border-[var(--studio-border-strong)] bg-[var(--studio-surface)] text-muted-foreground hover:text-foreground'
                                      )}
                                    >
                                      {shot.continuityFromPrev ? (
                                        <IconLink className="size-3.5" />
                                      ) : (
                                        <IconCut className="size-3.5" />
                                      )}
                                    </button>
                                  </PopoverTrigger>
                                  <PopoverContent className="flex w-64 flex-col gap-3">
                                    <div className="flex items-center justify-between">
                                      <span className="text-sm font-semibold">
                                        镜 {idx} → 镜 {idx + 1} 衔接
                                      </span>
                                      <Button
                                        size="xs"
                                        variant={shot.continuityFromPrev ? 'accent' : 'secondary'}
                                        onClick={() =>
                                          onToggleShotContinuity(shot.id, !shot.continuityFromPrev)
                                        }
                                      >
                                        {shot.continuityFromPrev ? '已开续拍' : '开启续拍'}
                                      </Button>
                                    </div>
                                    {shot.continuityFromPrev && onChangeShotContinuityOverlap && (
                                      <div className="flex flex-col gap-1.5">
                                        <div className="flex justify-between text-xs text-muted-foreground">
                                          <span>衔接重叠帧</span>
                                          <span className="font-mono text-foreground">
                                            {shot.continuityOverlap} 帧
                                          </span>
                                        </div>
                                        <Slider
                                          min={5}
                                          max={56}
                                          step={17}
                                          value={[
                                            [5, 22, 39, 56].reduce((best, c) =>
                                              Math.abs(c - (shot.continuityOverlap || 22)) <
                                              Math.abs(best - (shot.continuityOverlap || 22))
                                                ? c
                                                : best
                                            )
                                          ]}
                                          onValueChange={([v]) =>
                                            onChangeShotContinuityOverlap(shot.id, v)
                                          }
                                        />
                                      </div>
                                    )}
                                  </PopoverContent>
                                </Popover>
                              </div>
                            )}
                          </React.Fragment>
                        )
                      })}

                      {/* 拖拽中的完整视频片段悬浮本体 + 精确落点插入线 */}
                      {draggingClip && (() => {
                        const dragSeg = videoLayout.items.find((it) => it.shot.id === draggingClip.shotId)
                        if (!dragSeg) return null
                        const dShot = dragSeg.shot
                        const dIdx = dragSeg.index
                        const dWidth = Math.max(14, draggingClip.widthPx - 2)
                        const showInsertLine =
                          draggingClip.insertBeforeIdx !== draggingClip.fromIdx &&
                          draggingClip.insertBeforeIdx !== draggingClip.fromIdx + 1
                        const insertLinePx =
                          draggingClip.insertBeforeIdx <= 0
                            ? 0
                            : draggingClip.insertBeforeIdx >= videoLayout.items.length
                              ? videoLayout.totalSec * pxPerSec
                              : videoLayout.items[draggingClip.insertBeforeIdx].leftPx

                        return (
                          <>
                            {showInsertLine && (
                              <div
                                style={{ left: insertLinePx - 1.5 }}
                                className="pointer-events-none absolute bottom-1 top-1 z-45 w-[3px] rounded-full bg-blue-500 shadow-[0_0_10px_rgba(59,130,246,0.95)]"
                              >
                                <span className="absolute -left-[3.5px] -top-1 size-2.5 rounded-full border-2 border-white bg-blue-500 shadow" />
                                <span className="absolute -bottom-1 -left-[3.5px] size-2.5 rounded-full border-2 border-white bg-blue-500 shadow" />
                              </div>
                            )}
                            <div
                              style={{
                                left: draggingClip.ghostLeftPx + 1,
                                width: dWidth
                              }}
                              className="pointer-events-none absolute bottom-2 top-2 z-40 -translate-y-1 scale-[1.015] overflow-hidden rounded-xl border-2 border-[var(--studio-accent)] bg-[#141518] shadow-[0_14px_32px_rgba(0,0,0,0.5)] ring-2 ring-blue-500/35"
                            >
                              {dShot.thumbUrl ? (
                                <img
                                  src={dShot.thumbUrl}
                                  alt={dShot.title}
                                  draggable={false}
                                  className="pointer-events-none select-none absolute inset-0 size-full object-cover opacity-92"
                                />
                              ) : (
                                <div className="absolute inset-0 flex items-center justify-center px-3 text-center text-xs text-white/55 line-clamp-2">
                                  {dWidth >= 64 ? dShot.prompt || '待生成画面' : ''}
                                </div>
                              )}
                              <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/65 via-transparent to-black/75" />
                              <div className="absolute left-2 right-2 top-2 flex items-center gap-1.5 text-xs font-semibold text-white">
                                <span className="truncate">
                                  #{String(dIdx + 1).padStart(2, '0')}
                                  {dWidth >= 95 ? ` ${dShot.title}` : ''}
                                </span>
                                {dWidth >= 175 && (
                                  <span className="shrink-0 rounded bg-white/15 px-1.5 py-0.5 text-[10.5px] font-medium">
                                    {dShot.modeLabel}
                                  </span>
                                )}
                              </div>
                              {dWidth >= 52 && (
                                <div className="absolute bottom-1.5 left-2 right-2.5 flex items-center justify-between gap-1 text-xs text-white/95">
                                  <span className="inline-flex min-w-0 items-center gap-1.5">
                                    <span
                                      className={cn(
                                        'size-2 shrink-0 rounded-full',
                                        dShot.hasTake ? 'bg-emerald-400' : 'bg-slate-400'
                                      )}
                                    />
                                    {dWidth >= 105 && (
                                      <span className="truncate">
                                        {dShot.hasTake ? '移动中' : '未生成'}
                                      </span>
                                    )}
                                  </span>
                                  <span className="shrink-0 font-mono font-semibold tabular-nums">
                                    {dragSeg.durSec.toFixed(1)}s
                                  </span>
                                </div>
                              )}
                            </div>
                          </>
                        )
                      })()}

                      {/* 末尾轻量新增分镜按钮 */}
                      <button
                        type="button"
                        style={{ left: videoLayout.totalSec * pxPerSec + 12 }}
                        onClick={onAddShot}
                        className="absolute bottom-2 top-2 flex w-22 flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-[var(--studio-border-strong)] bg-[var(--studio-surface)]/60 text-xs font-medium text-muted-foreground transition hover:border-[var(--studio-accent)] hover:text-foreground cursor-pointer"
                      >
                        <IconPlus className="size-5" />
                        <span>加分镜</span>
                      </button>
                    </div>
                  </div>

                  {/* 3. A1..An 多轨独立音频（剪映风波形与音量包络 62px） */}
                  {audioTracks.map((track, trackIdx) => {
                    const roleStyle = getRoleBadgeStyle(track.role)
                    const trackDimmed = track.muted || (anySolo && !track.solo)
                    const isDropHover = dropHoverTrackId === track.id

                    const visibleClips: SharedAudioClip[] = track.clips
                      .filter(
                        (c) =>
                          !(
                            dragAudioPreview &&
                            dragAudioPreview.clipId === c.id &&
                            dragAudioPreview.targetTrackId !== track.id
                          )
                      )
                      .map((c) =>
                        dragAudioPreview && dragAudioPreview.clipId === c.id
                          ? {
                              ...c,
                              startSec: dragAudioPreview.startSec,
                              trimStartSec: dragAudioPreview.trimStartSec,
                              durationSec: dragAudioPreview.durationSec
                            }
                          : c
                      )

                    if (
                      dragAudioPreview &&
                      dragAudioPreview.targetTrackId === track.id &&
                      dragAudioPreview.trackId !== track.id
                    ) {
                      const origTrack = audioTracks.find((t) => t.id === dragAudioPreview.trackId)
                      const origClip = origTrack?.clips.find((c) => c.id === dragAudioPreview.clipId)
                      if (origClip) {
                        visibleClips.push({
                          ...origClip,
                          startSec: dragAudioPreview.startSec,
                          trimStartSec: dragAudioPreview.trimStartSec,
                          durationSec: dragAudioPreview.durationSec
                        })
                      }
                    }

                    return (
                      <div
                        key={track.id}
                        className="flex h-[62px] shrink-0 border-b border-[var(--studio-border)]"
                      >
                        {!headerCollapsed && (
                          <div
                            style={{ width: headerW }}
                            className="flex shrink-0 flex-col justify-between border-r border-[var(--studio-border)] bg-[var(--studio-surface)] px-2 py-1"
                          >
                            <div className="flex items-center justify-between gap-1">
                              <div className="flex min-w-0 flex-1 items-center gap-1">
                                <span
                                  className={cn(
                                    'inline-flex h-4.5 shrink-0 items-center rounded border px-1 font-mono text-[10px] font-bold',
                                    roleStyle.pill
                                  )}
                                >
                                  A{trackIdx + 1}
                                </span>
                                {editingTrackId === track.id ? (
                                  <Input
                                    autoFocus
                                    value={trackNameDraft}
                                    onChange={(e) => setTrackNameDraft(e.target.value)}
                                    onBlur={() => commitTrackRename(track.id)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') commitTrackRename(track.id)
                                      if (e.key === 'Escape') setEditingTrackId(null)
                                    }}
                                    className="h-5 px-1 text-[11px]"
                                  />
                                ) : (
                                  <button
                                    type="button"
                                    onDoubleClick={() => {
                                      setEditingTrackId(track.id)
                                      setTrackNameDraft(track.name)
                                    }}
                                    title="双击重命名音轨"
                                    className="truncate text-left text-[11.5px] font-medium text-foreground hover:text-[var(--studio-accent)] cursor-text"
                                  >
                                    {track.name}
                                  </button>
                                )}
                              </div>

                              {(onImportAudioFilesToTrack || onPlaceLibraryAudioToTrack) && (
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild>
                                    <button
                                      type="button"
                                      disabled={track.locked}
                                      title="向此轨道添加音频"
                                      className="flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-[var(--studio-surface-2)] hover:text-foreground disabled:opacity-35 cursor-pointer"
                                    >
                                      <IconPlus className="size-3.5" />
                                    </button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent align="start" className="w-52">
                                    {onImportAudioFilesToTrack && (
                                      <DropdownMenuItem
                                        onClick={() =>
                                          onImportAudioFilesToTrack(track.id, livePlayheadSecRef.current)
                                        }
                                      >
                                        <IconFolderPlus className="text-[var(--studio-accent)]" />
                                        导入本地音频（MP3/WAV）…
                                      </DropdownMenuItem>
                                    )}
                                    {libraryAudios.length > 0 && onPlaceLibraryAudioToTrack && (
                                      <>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuLabel>从剧组音频库插入到播放头</DropdownMenuLabel>
                                        {libraryAudios.map((aud) => (
                                          <DropdownMenuItem
                                            key={aud.id}
                                            onClick={() =>
                                              onPlaceLibraryAudioToTrack(
                                                track.id,
                                                aud.relPath,
                                                aud.name,
                                                livePlayheadSecRef.current
                                              )
                                            }
                                          >
                                            <IconMusic className="text-amber-500" />
                                            <span className="truncate">{aud.name}</span>
                                          </DropdownMenuItem>
                                        ))}
                                      </>
                                    )}
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              )}
                            </div>

                            <div className="flex items-center justify-between gap-1">
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  title={track.muted ? '取消静音' : '静音此音轨'}
                                  onClick={() => onUpdateAudioTrack?.(track.id, { muted: !track.muted })}
                                  className={cn(
                                    'flex h-4.5 w-5 items-center justify-center rounded text-[10px] font-bold transition cursor-pointer',
                                    track.muted
                                      ? 'bg-rose-500 text-white'
                                      : 'bg-[var(--studio-surface-2)] text-muted-foreground hover:text-foreground'
                                  )}
                                >
                                  M
                                </button>
                                <button
                                  type="button"
                                  title={track.solo ? '取消独奏' : '独奏此音轨'}
                                  onClick={() => onUpdateAudioTrack?.(track.id, { solo: !track.solo })}
                                  className={cn(
                                    'flex h-4.5 w-5 items-center justify-center rounded text-[10px] font-bold transition cursor-pointer',
                                    track.solo
                                      ? 'bg-amber-500 text-white'
                                      : 'bg-[var(--studio-surface-2)] text-muted-foreground hover:text-foreground'
                                  )}
                                >
                                  S
                                </button>
                                <Popover>
                                  <PopoverTrigger asChild>
                                    <button
                                      type="button"
                                      title="调节本轨整体音量"
                                      className="rounded px-1 py-0.5 font-mono text-[10px] tabular-nums text-muted-foreground hover:bg-[var(--studio-surface-2)] hover:text-foreground cursor-pointer"
                                    >
                                      {Math.round((track.volume ?? 1) * 100)}%
                                    </button>
                                  </PopoverTrigger>
                                  <PopoverContent side="right" className="flex w-52 flex-col gap-2 p-3 text-xs">
                                    <div className="flex justify-between font-medium">
                                      <span>{track.name} 音量</span>
                                      <span className="font-mono tabular-nums">
                                        {Math.round((track.volume ?? 1) * 100)}%
                                      </span>
                                    </div>
                                    <Slider
                                      min={0}
                                      max={2}
                                      step={0.05}
                                      value={[track.volume ?? 1]}
                                      onValueChange={([v]) =>
                                        onUpdateAudioTrack?.(track.id, { volume: Number(v.toFixed(2)) })
                                      }
                                    />
                                  </PopoverContent>
                                </Popover>
                              </div>

                              <div className="flex items-center gap-0.5">
                                {track.locked && (
                                  <button
                                    type="button"
                                    title="解锁轨道"
                                    onClick={() => onUpdateAudioTrack?.(track.id, { locked: false })}
                                    className="flex size-4.5 items-center justify-center rounded text-amber-500 hover:bg-[var(--studio-surface-2)] cursor-pointer"
                                  >
                                    <IconLock className="size-3" />
                                  </button>
                                )}
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild>
                                    <button
                                      type="button"
                                      title="音轨设置"
                                      className="flex size-4.5 items-center justify-center rounded text-muted-foreground hover:bg-[var(--studio-surface-2)] hover:text-foreground cursor-pointer"
                                    >
                                      <IconDots className="size-3.5" />
                                    </button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent align="start" className="w-48">
                                    <DropdownMenuItem
                                      onClick={() => {
                                        setEditingTrackId(track.id)
                                        setTrackNameDraft(track.name)
                                      }}
                                    >
                                      重命名轨道
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                      onClick={() =>
                                        onUpdateAudioTrack?.(track.id, { locked: !track.locked })
                                      }
                                    >
                                      {track.locked ? (
                                        <IconLockOpen className="text-muted-foreground" />
                                      ) : (
                                        <IconLock className="text-muted-foreground" />
                                      )}
                                      {track.locked ? '解锁此轨道' : '锁定此轨道'}
                                    </DropdownMenuItem>
                                    {onDeleteAudioTrack && (
                                      <>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem
                                          variant="destructive"
                                          onClick={() => onDeleteAudioTrack(track.id)}
                                        >
                                          <IconTrash />
                                          删除此音轨
                                        </DropdownMenuItem>
                                      </>
                                    )}
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              </div>
                            </div>
                          </div>
                        )}

                        {/* 音频轨右侧内容区（空白处左键拖动 1:1 抓手平移） */}
                        <div
                          ref={(el) => {
                            audioLaneRefs.current[track.id] = el
                          }}
                          onDragOver={(e) => {
                            if (track.locked) return
                            if (e.dataTransfer.types.includes(audioDragMime)) {
                              e.preventDefault()
                              setDropHoverTrackId(track.id)
                            }
                          }}
                          onDragLeave={() => {
                            if (dropHoverTrackId === track.id) setDropHoverTrackId(null)
                          }}
                          onDrop={(e) => handleLaneDropAsset(e, track)}
                          onPointerDown={(e) => {
                            if (e.button === 0 && e.target === e.currentTarget) {
                              setSelectedAudio(null)
                              startHandPan(e)
                            }
                          }}
                          className={cn(
                            'relative flex-1 cursor-grab transition-colors active:cursor-grabbing',
                            isDropHover
                              ? 'bg-blue-500/12 ring-1 ring-inset ring-[var(--studio-accent)]'
                              : 'bg-[var(--studio-surface-2)]/10'
                          )}
                        >
                          {visibleClips.length === 0 && onImportAudioFilesToTrack && (
                            <button
                              type="button"
                              disabled={track.locked}
                              onClick={(e) => {
                                e.stopPropagation()
                                onImportAudioFilesToTrack(track.id, livePlayheadSecRef.current)
                              }}
                              className="absolute left-3 top-1/2 inline-flex -translate-y-1/2 items-center gap-1.5 rounded-lg border border-dashed border-[var(--studio-border-strong)] bg-[var(--studio-surface)]/65 px-2.5 py-1 text-xs text-muted-foreground transition hover:border-[var(--studio-accent)] hover:text-foreground disabled:opacity-40 cursor-pointer"
                            >
                              {roleStyle.icon}
                              <span>
                                {headerCollapsed
                                  ? `A${trackIdx + 1} · 点击导入音频或拖入此轨`
                                  : '导入音频，或从左侧音频库拖放到此轨'}
                              </span>
                            </button>
                          )}

                          {visibleClips.map((clip) => {
                            const leftPx = clip.startSec * pxPerSec
                            const widthPx = Math.max(18, clip.durationSec * pxPerSec)

                            return (
                              <AudioClipCard
                                key={clip.id}
                                clip={clip}
                                role={track.role}
                                mediaUrl={resolveAudioUrl ? resolveAudioUrl(clip.relPath) : undefined}
                                leftPx={leftPx}
                                widthPx={widthPx}
                                selected={
                                  selectedAudio?.trackId === track.id &&
                                  selectedAudio?.clipId === clip.id
                                }
                                dimmed={trackDimmed}
                                locked={track.locked}
                                canSplitAtPlayhead={Boolean(onSplitAudioClipAtPlayhead)}
                                onSelect={() => setSelectedAudio({ trackId: track.id, clipId: clip.id })}
                                onStartMove={(e) => startAudioClipMove(e, track.id, clip)}
                                onStartTrim={(e, edge) => startAudioClipTrim(e, track.id, clip, edge)}
                                onPatch={(patch) => onPatchAudioClip?.(track.id, clip.id, patch)}
                                onSplitAtPlayhead={() =>
                                  onSplitAudioClipAtPlayhead?.(
                                    track.id,
                                    clip.id,
                                    livePlayheadSecRef.current
                                  )
                                }
                                onDuplicate={() => onDuplicateAudioClip?.(track.id, clip)}
                                onDelete={() => {
                                  onDeleteAudioClip?.(track.id, clip)
                                  if (selectedAudio?.clipId === clip.id) setSelectedAudio(null)
                                }}
                                onRevealFile={onRevealAudioFile}
                              />
                            )
                          })}
                        </div>
                      </div>
                    )
                  })}

                  {/* 4. 底部快捷新增音轨行（支持多轨混音时展示） */}
                  {hasMultiTrackAudio && onAddAudioTrack && (
                    <div className="flex h-9 shrink-0 items-center bg-[var(--studio-surface-2)]/12">
                      {!headerCollapsed && (
                        <div
                          style={{ width: headerW }}
                          className="flex h-full shrink-0 items-center gap-1.5 border-r border-[var(--studio-border)] bg-[var(--studio-surface)] px-2.5 text-xs font-medium text-muted-foreground"
                        >
                          <IconHeadphones className="size-3.5 text-[var(--studio-accent)]" />
                          <span>多轨混音</span>
                        </div>
                      )}
                      <div className="flex items-center gap-2 px-3">
                        <button
                          type="button"
                          onClick={() => onAddAudioTrack('sfx')}
                          className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 text-xs font-medium text-amber-700 transition hover:bg-amber-500/18 dark:text-amber-300 cursor-pointer"
                        >
                          <IconPlus className="size-3.5" />
                          音效或配乐轨
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </ContextMenuTrigger>

          {renderTrackContextMenu()}
        </ContextMenu>
      ) : (
        /* 视图 B：故事板卡片流 */
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <div className="flex flex-1 items-center gap-3 overflow-x-auto overflow-y-hidden bg-[var(--studio-surface-2)]/30 px-3.5 py-3">
              {shots.map((shot, idx) => {
                const isActive = shot.id === activeShotId

                return (
                  <ContextMenu key={shot.id}>
                    <ContextMenuTrigger asChild>
                      <div
                        draggable
                        onDragStart={(e) => {
                          setDraggingShotId(shot.id)
                          e.dataTransfer.effectAllowed = 'move'
                          e.dataTransfer.setData('application/x-tela-shot', shot.id)
                          const rect = e.currentTarget.getBoundingClientRect()
                          e.dataTransfer.setDragImage(
                            e.currentTarget,
                            Math.max(0, Math.round(e.clientX - rect.left)),
                            Math.max(0, Math.round(e.clientY - rect.top))
                          )
                        }}
                        onDragOver={(e) => {
                          if (!draggingShotId) return
                          e.preventDefault()
                          e.dataTransfer.dropEffect = 'move'
                          if (draggingShotId !== shot.id) {
                            const rect = e.currentTarget.getBoundingClientRect()
                            setDragOverSide(
                              e.clientX - rect.left < rect.width / 2 ? 'left' : 'right'
                            )
                            setDragOverShotId(shot.id)
                          }
                        }}
                        onDragLeave={() => {
                          if (dragOverShotId === shot.id) setDragOverShotId(null)
                        }}
                        onDrop={(e) => {
                          if (!draggingShotId) return
                          e.preventDefault()
                          handleDropReorderShot(draggingShotId, shot.id, dragOverSide)
                          setDraggingShotId(null)
                          setDragOverShotId(null)
                        }}
                        onDragEnd={() => {
                          setDraggingShotId(null)
                          setDragOverShotId(null)
                        }}
                        onClick={() => onSelectShot(shot.id)}
                        onDoubleClick={(e) => {
                          e.stopPropagation()
                          onSelectShot(shot.id)
                          onJumpAndPlayShot?.(shot.id)
                        }}
                        className={cn(
                          'group relative flex w-[238px] shrink-0 cursor-grab active:cursor-grabbing flex-col overflow-hidden rounded-xl border bg-[var(--studio-surface)] transition-all',
                          isActive
                            ? 'border-[var(--studio-accent)] ring-2 ring-blue-500/20 shadow-md'
                            : 'border-[var(--studio-border)] hover:border-[var(--studio-border-strong)]',
                          draggingShotId === shot.id && 'scale-[0.98] opacity-40 border-dashed',
                          dragOverShotId === shot.id && 'border-blue-500 ring-2 ring-blue-500/40'
                        )}
                      >
                        {dragOverShotId === shot.id &&
                          draggingShotId !== null &&
                          draggingShotId !== shot.id && (
                            <div
                              className={cn(
                                'pointer-events-none absolute inset-y-0 z-30 w-[4px] bg-blue-500 shadow-[0_0_10px_rgba(59,130,246,0.95)]',
                                dragOverSide === 'left' ? 'left-0' : 'right-0'
                              )}
                            />
                          )}
                        <div className="relative aspect-video w-full shrink-0 overflow-hidden bg-[var(--studio-surface-2)]">
                          {shot.thumbUrl ? (
                            <TimelineClipThumb
                              src={shot.thumbUrl}
                              alt={shot.title}
                              loadedOpacityClass="opacity-100"
                              mediaLoading={Boolean(shot.isMediaLoading)}
                              suppressSpinner={shot.isRunning}
                            />
                          ) : (
                            <>
                              <div className="absolute inset-0 flex items-center justify-center bg-[#141518] px-3 text-center text-xs text-white/45 line-clamp-2">
                                {shot.prompt || '待生成画面'}
                              </div>
                              {shot.isMediaLoading && !shot.isRunning && (
                                <div
                                  data-clip-loading="true"
                                  className="pointer-events-none absolute inset-0 z-15 flex items-center justify-center bg-black/32"
                                >
                                  <span className="flex size-7 items-center justify-center rounded-full border border-white/15 bg-black/62 text-white shadow backdrop-blur-xs">
                                    <IconLoader2 className="size-4 animate-spin" />
                                  </span>
                                </div>
                              )}
                            </>
                          )}
                          {shot.isRunning && (
                            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-1.5 bg-black/65 text-white">
                              <IconLoader2 className="size-6 animate-spin text-blue-400" />
                              <span className="font-mono text-xs font-semibold text-blue-200">
                                {shot.runningLabel || `${shot.runningProgress ?? 0}%`}
                              </span>
                            </div>
                          )}
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="absolute left-2 top-2 z-10 inline-flex items-center gap-1.5 rounded-md bg-black/75 px-2 py-0.5 text-xs font-semibold text-white"
                          >
                            {showRunSelectCheckboxes && (
                              <Checkbox
                                checked={shot.selectedForRun}
                                onCheckedChange={(checked) =>
                                  onToggleShotRunSelect(shot.id, Boolean(checked))
                                }
                                className="size-3.5 border-white/45 bg-transparent"
                              />
                            )}
                            <span>
                              #{String(idx + 1).padStart(2, '0')} · {shot.modeLabel}
                            </span>
                          </div>
                          {!shot.isRunning && (
                            <button
                              type="button"
                              disabled={anyRunning}
                              title={shot.hasTake ? '重新生成此镜头' : '生成此镜头'}
                              onClick={(e) => {
                                e.stopPropagation()
                                onRunSingleShot(shot.id)
                              }}
                              className={cn(
                                'absolute right-2 top-2 z-20 flex size-6.5 items-center justify-center rounded-full text-white opacity-0 shadow transition group-hover:opacity-100 disabled:pointer-events-none cursor-pointer',
                                shot.hasTake
                                  ? 'bg-black/80 hover:bg-emerald-600'
                                  : 'bg-blue-600 hover:bg-blue-500'
                              )}
                            >
                              {shot.hasTake ? (
                                <IconRefresh className="size-3.5" />
                              ) : (
                                <IconSparkles className="size-3.5" />
                              )}
                            </button>
                          )}
                          <span className="absolute bottom-2 right-2 z-10 rounded-md bg-black/75 px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-white">
                            {shot.durationSec.toFixed(1)}s
                          </span>
                        </div>

                        <div className="flex items-center justify-between gap-2 px-3 py-2">
                          <span className="truncate text-[13.5px] font-semibold text-foreground">
                            {shot.title}
                          </span>
                          {shot.continuityFromPrev && idx > 0 && canUseContinuity && (
                            <span className="shrink-0 rounded-md bg-blue-500/12 px-1.5 py-0.5 text-xs font-medium text-blue-600 dark:text-blue-400">
                              续拍
                            </span>
                          )}
                        </div>
                      </div>
                    </ContextMenuTrigger>
                    {renderShotContextMenu(shot, idx)}
                  </ContextMenu>
                )
              })}

              <button
                type="button"
                onClick={onAddShot}
                className="flex h-[168px] w-[124px] shrink-0 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--studio-border-strong)] bg-[var(--studio-surface)]/60 text-[13px] font-medium text-muted-foreground transition hover:border-[var(--studio-accent)] hover:text-foreground cursor-pointer"
              >
                <IconPlus className="size-6" />
                <span>新增分镜</span>
              </button>
            </div>
          </ContextMenuTrigger>

          {renderTrackContextMenu()}
        </ContextMenu>
      )}

      {/* 剧本拆镜 Dialog */}
      <TimelineScriptDialog
        open={scriptModalOpen}
        onOpenChange={handleScriptDialogChange}
        onSubmitScript={onSubmitBatchScript}
      />
    </section>
  )
}
