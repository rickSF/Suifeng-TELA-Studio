import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  IconArrowRightCircle,
  IconBrush,
  IconCamera,
  IconChevronDown,
  IconColumns,
  IconCut,
  IconDots,
  IconGridDots,
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarLeftExpand,
  IconLayoutSidebarRightCollapse,
  IconLayoutSidebarRightExpand,
  IconLoader2,
  IconMaximize,
  IconMovie,
  IconMusic,
  IconPhoto,
  IconPlayerPause,
  IconPlayerPlay,
  IconPlayerStop,
  IconScissors,
  IconSparkles,
  IconVideo,
  IconWand,
  IconZoomIn
} from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Progress } from '@/components/ui/primitives'
import { Popover, PopoverContent, PopoverTrigger, Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/popover'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/menus'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import {
  BeforeAfterSlider,
  fitMonitorAspectBox,
  MonitorDoubleBufferPlayer,
  MonitorFullscreenBar,
  MonitorGuideOverlay,
  StudioImage
} from '@pixlab-studio/studio'
import { useTimelineAudioEngine } from '@/features/director/useTimelineAudioEngine'
import type { PlayheadBus } from '@/features/director/playheadBus'
import { buildMediaUrl, buildVideoPreviewUrl, telaApi } from '@/shared/lib/telaBridge'
import {
  computeCanvasDimensions,
  createAssetId,
  createEmptyShot,
  formatTimecode,
  getActiveShotTake,
  getNextSlotIndexForProject,
  getShotTimelineDuration,
  getShotTrimBounds,
  MAX_SHOT_DURATION_SEC,
  resolveTakeCompareInfo
} from '@/shared/lib/directorHelpers'
import { useStudioStore } from '@/stores/useStudioStore'
import { cn } from '@/lib/utils'

/** 离散播放状态（高频时间码已剥离至 PlayheadBus，彻底消除 60fps 全树重渲染） */
export interface DirectorPlaybackState {
  mode: 'program' | 'compare' | 'source'
  playScope: 'movie'
  isPlaying: boolean
  isBuffering?: boolean
  loopEnabled: boolean
  muted: boolean
  volume: number
  playbackRate: number
  isFullscreen: boolean
  totalSec: number
}

export interface DirectorMonitorHandle {
  togglePlay: () => void
  seekGlobal: (globalSec: number, isScrubbing?: boolean) => void
  endScrub: () => void
  stepFrame: (delta: number) => void
  jumpShot: (delta: -1 | 1) => void
  jumpAndPlayShot: (shotId: string) => void
  cycleSpeed: () => void
  toggleLoop: () => void
  toggleMute: () => void
  setVolume: (vol: number) => void
  toggleFullscreen: () => void
  getCurrentShotTime: () => number
}

interface Props {
  playheadBus: PlayheadBus
  showAssetBin: boolean
  showInspector: boolean
  onToggleAssetBin: () => void
  onToggleInspector: () => void
  onOpenMaskEditor: (imageUrl: string) => void
  onPlaybackChange: (state: DirectorPlaybackState) => void
}

const SPEED_STEPS = [0.5, 1.0, 1.5, 2.0]
const ZOOM_PRESETS: Array<{ value: number; label: string }> = [
  { value: 0.5, label: '50%' },
  { value: 0.75, label: '75%' },
  { value: 1, label: '适配画面' },
  { value: 1.25, label: '125%' },
  { value: 1.5, label: '150%' },
  { value: 2, label: '200%' }
]

export const DirectorMonitorStage = forwardRef<DirectorMonitorHandle, Props>(
  (
    {
      playheadBus,
      showAssetBin,
      showInspector,
      onToggleAssetBin,
      onToggleInspector,
      onOpenMaskEditor,
      onPlaybackChange
    },
    ref
  ) => {
    const project = useStudioStore((s) => s.activeProject)
    const activeShotId = useStudioStore((s) => s.activeShotId)
    const setActiveShotId = useStudioStore((s) => s.setActiveShotId)
    const liveJobs = useStudioStore((s) => s.liveJobs)
    const doctor = useStudioStore((s) => s.doctor)
    const updateProject = useStudioStore((s) => s.updateProject)
    const updateActiveShot = useStudioStore((s) => s.updateActiveShot)
    const upscaleTake = useStudioStore((s) => s.upscaleTake)
    const runShot = useStudioStore((s) => s.runShot)
    const cancelRender = useStudioStore((s) => s.cancelRender)
    const clearJobError = useStudioStore((s) => s.clearJobError)
    const pushToast = useStudioStore((s) => s.pushToast)

    const rootRef = useRef<HTMLElement | null>(null)
    const stageRef = useRef<HTMLDivElement | null>(null)

    // 双缓冲 A/B 乒乓视频槽（与 pixlab-web-ui 同款：预加载下一镜、无缝零黑闪切换）
    const videoRefA = useRef<HTMLVideoElement | null>(null)
    const videoRefB = useRef<HTMLVideoElement | null>(null)
    const [activeSlot, setActiveSlot] = useState<0 | 1>(0)
    const [slotUrls, setSlotUrls] = useState<[string, string]>(['', ''])
    const activeSlotRef = useRef<0 | 1>(0)
    const slotUrlsRef = useRef<[string, string]>(['', ''])
    const pendingSwapSlotRef = useRef<0 | 1 | null>(null)
    const pendingSwapSeekSecRef = useRef<number>(0)

    const sourceVideoRef = useRef<HTMLVideoElement | null>(null)
    const sourceTimecodeRef = useRef<HTMLSpanElement | null>(null)
    const fsTimecodeRef = useRef<HTMLSpanElement | null>(null)

    // 高频时间状态保存在 Ref 中并通过 PlayheadBus 发布，零 React 重渲染
    const currentShotTimeRef = useRef(0)
    const sourceTimeSecRef = useRef(0)
    const pendingSeekLocalRef = useRef<number | null>(null)
    const pendingVideoSeekRef = useRef<number | null>(null)
    const pendingSourceSeekRef = useRef<number | null>(null)
    const wantAutoPlayNextRef = useRef(false)

    const [stageSize, setStageSize] = useState({ width: 800, height: 450 })
    const [naturalMediaSize, setNaturalMediaSize] = useState<{ width: number; height: number } | null>(null)
    const [naturalSourceSize, setNaturalSourceSize] = useState<{ width: number; height: number } | null>(null)

    const [mode, setMode] = useState<'program' | 'compare' | 'source'>('program')
    const [isPlaying, setIsPlaying] = useState(false)
    const [isVideoLoading, setIsVideoLoading] = useState(false)
    const [isScrubbingAudio, setIsScrubbingAudio] = useState(false)
    const [videoDecodeError, setVideoDecodeError] = useState<string | null>(null)
    const [loopEnabled, setLoopEnabled] = useState(true)
    const [muted, setMuted] = useState(false)
    const [volume, setVolume] = useState(1.0)
    const [playbackRate, setPlaybackRate] = useState(1.0)
    const [zoomFactor, setZoomFactor] = useState<number>(1)
    const [panOffset, setPanOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
    const [panningStage, setPanningStage] = useState(false)
    const [guideMode, setGuideMode] = useState<'none' | 'thirds' | 'safe'>('none')
    const [isFullscreen, setIsFullscreen] = useState(false)
    const [fsSliderSec, setFsSliderSec] = useState(0)
    const [busyAction, setBusyAction] = useState(false)

    // Source split popover & destructive overwrite confirmation
    const [splitMenuOpen, setSplitMenuOpen] = useState(false)
    const [equalSplitCount, setEqualSplitCount] = useState(4)
    const [detectingSource, setDetectingSource] = useState(false)
    const [pendingReplaceConfirm, setPendingReplaceConfirm] = useState<null | {
      title: string
      description: string
      action: () => void | Promise<void>
    }>(null)

    const panCleanupRef = useRef<(() => void) | null>(null)
    const lastLoadedShotIdRef = useRef<string | null>(null)

    useEffect(() => {
      return () => {
        panCleanupRef.current?.()
        panCleanupRef.current = null
      }
    }, [])

    const isPlayingRef = useRef(isPlaying)
    isPlayingRef.current = isPlaying
    const playbackRateRef = useRef(playbackRate)
    playbackRateRef.current = playbackRate
    const mutedRef = useRef(muted)
    mutedRef.current = muted
    const volumeRef = useRef(volume)
    volumeRef.current = volume

    const getSlotVideoEl = useCallback(
      (slot: 0 | 1): HTMLVideoElement | null => (slot === 0 ? videoRefA.current : videoRefB.current),
      []
    )
    const getActiveVideoEl = useCallback(
      (): HTMLVideoElement | null => getSlotVideoEl(activeSlotRef.current),
      [getSlotVideoEl]
    )
    const getStandbySlot = useCallback((): 0 | 1 => (activeSlotRef.current === 0 ? 1 : 0), [])

    // 实时监听审片舞台可用宽高（拖拽任意分栏、时间轴高度、缩放窗口或全屏时立即等比自适应）
    useEffect(() => {
      const el = stageRef.current
      if (!el) return
      const update = () => {
        const w = el.clientWidth
        const h = el.clientHeight
        if (w > 0 && h > 0) {
          setStageSize((prev) =>
            prev.width === w && prev.height === h ? prev : { width: w, height: h }
          )
        }
      }
      update()
      const obs = new ResizeObserver(update)
      obs.observe(el)
      return () => obs.disconnect()
    }, [])

    useEffect(() => {
      if (zoomFactor <= 1 && (panOffset.x !== 0 || panOffset.y !== 0)) {
        setPanOffset({ x: 0, y: 0 })
      }
    }, [zoomFactor, panOffset.x, panOffset.y])

    // 监视器舞台支持 Ctrl + 滚轮缩放画面
    useEffect(() => {
      const el = stageRef.current
      if (!el) return
      const onWheel = (e: WheelEvent) => {
        if (!e.ctrlKey && !e.metaKey) return
        e.preventDefault()
        const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15
        setZoomFactor((z) => {
          const next = Math.max(0.5, Math.min(3, Number((z * factor).toFixed(2))))
          return Math.abs(next - 1) < 0.06 ? 1 : next
        })
      }
      el.addEventListener('wheel', onWheel, { passive: false })
      return () => el.removeEventListener('wheel', onWheel)
    }, [])

    const shotIndex = useMemo(
      () => project?.shots.findIndex((s) => s.id === activeShotId) ?? -1,
      [project, activeShotId]
    )
    const shot = shotIndex >= 0 && project ? project.shots[shotIndex] : project?.shots[0] || null
    const activeTake = useMemo(() => getActiveShotTake(shot), [shot])
    const activeTrim = useMemo(() => getShotTrimBounds(shot), [shot])
    const compareInfo = useMemo(
      () => resolveTakeCompareInfo(project, shot, activeTake),
      [project, shot, activeTake]
    )
    const sourceClip = project?.sourceTimeline.clips[0] || null
    const showSourceTab = Boolean(sourceClip || shot?.mode === 'v2v' || shot?.mode === 'rv2v')
    const showModeSwitcher = Boolean(compareInfo || showSourceTab)

    const shotOffsets = useMemo(() => {
      const map: Record<string, { start: number; duration: number; index: number }> = {}
      const list: Array<{ id: string; start: number; duration: number; index: number }> = []
      let acc = 0
      ;(project?.shots || []).forEach((s, index) => {
        const dur = getShotTimelineDuration(s)
        map[s.id] = { start: acc, duration: dur, index }
        list.push({ id: s.id, start: acc, duration: dur, index })
        acc += dur
      })
      return { map, list, total: Math.max(0.1, acc) }
    }, [project?.shots])

    const activeVideoUrl = activeTake
      ? buildVideoPreviewUrl(activeTake.relPath, activeTake.width, activeTake.height)
      : ''
    const isSourceFallback = Boolean(
      !activeVideoUrl && sourceClip && (shot?.mode === 'v2v' || shot?.mode === 'rv2v' || shot?.dubMode)
    )
    const programVideoUrl =
      activeVideoUrl ||
      (isSourceFallback && sourceClip
        ? buildVideoPreviewUrl(sourceClip.relPath, sourceClip.width, sourceClip.height)
        : '')
    const programBaseOffset = isSourceFallback
      ? Math.max(0, Number(shot?.sourceStartSec ?? 0))
      : activeTake
        ? activeTrim.trimStart
        : 0
    const hasOutPointCutoff =
      isSourceFallback || (Boolean(activeTake) && activeTrim.trimEnd > 0.01)
    const outPointCutoffGuardRef = useRef<string | null>(null)
    const handleProgramEndedRef = useRef<() => void>(() => {})

    // 预加载下一镜 URL 至后台备槽（全片连播零黑闪切换）
    const nextShotPreloadUrl = useMemo(() => {
      if (!project || mode !== 'program') return ''
      const shots = project.shots
      if (shots.length <= 1) return ''
      const nextShot = shots[shotIndex + 1] || (loopEnabled ? shots[0] : null)
      if (!nextShot || nextShot.id === shot?.id) return ''
      const nextTake = getActiveShotTake(nextShot)
      return nextTake
        ? buildVideoPreviewUrl(nextTake.relPath, nextTake.width, nextTake.height)
        : ''
    }, [project, mode, shotIndex, loopEnabled, shot?.id])

    const posterUrl = useMemo(() => {
      if (!shot) return ''
      if (activeTake?.thumbRelPath) return buildMediaUrl(activeTake.thumbRelPath)
      if (shot.startFrame?.relPath) return buildMediaUrl(shot.startFrame.relPath)
      if (shot.refs[0]?.relPath) return buildMediaUrl(shot.refs[0].relPath)
      return ''
    }, [shot, activeTake])

    // 切镜或换素材时复位自然尺寸探测，待新视频/图片 loadedmetadata 后精确更新
    useEffect(() => {
      setNaturalMediaSize(null)
    }, [shot?.id, programVideoUrl, posterUrl])

    useEffect(() => {
      if (!showSourceTab && mode === 'source') setMode('program')
    }, [showSourceTab, mode])

    useEffect(() => {
      if (!compareInfo && mode === 'compare') setMode('program')
    }, [compareInfo, mode])

    // 进入对比视图时暂停主监视器回放，防止双轨背景音串音
    useEffect(() => {
      if (mode === 'compare') {
        videoRefA.current?.pause()
        videoRefB.current?.pause()
        sourceVideoRef.current?.pause()
        setIsPlaying(false)
      }
    }, [mode])

    const liveJob = shot && liveJobs[shot.id]?.projectId === project?.id ? liveJobs[shot.id] : undefined
    const isRendering =
      liveJob &&
      (liveJob.status === 'queued' || liveJob.status === 'in_progress' || liveJob.status === 'saving')

    const fps = Math.max(1, project?.canvas.fps || 24)
    const activeShotStart = shot ? shotOffsets.map[shot.id]?.start || 0 : 0
    const activeShotDur = shot ? shotOffsets.map[shot.id]?.duration || getShotTimelineDuration(shot) : 5
    const activeShotDurRef = useRef(activeShotDur)
    activeShotDurRef.current = activeShotDur
    const audioTracks = project?.audioTracks || []
    const videoTrackMuted = Boolean(project?.videoTrackMuted)
    const videoTrackVolume = Math.max(0, Math.min(2, project?.videoTrackVolume ?? 1))

    const videoTrackMutedRef = useRef(videoTrackMuted)
    videoTrackMutedRef.current = videoTrackMuted
    const videoTrackVolumeRef = useRef(videoTrackVolume)
    videoTrackVolumeRef.current = videoTrackVolume

    const currentTotalSec =
      mode === 'source'
        ? Math.max(0.1, sourceClip?.durationSec || 5)
        : shotOffsets.total

    // 发布高频播放头快照（零 React state 写入）
    const emitPlayhead = useCallback(
      (shotLocalSec: number, srcSec: number, shotStartOverride?: number, totalOverride?: number) => {
        const startBase = shotStartOverride ?? activeShotStart
        const globalMovieSec = Math.max(0, startBase + shotLocalSec)
        const tot = totalOverride ?? currentTotalSec
        const currentSec = mode === 'source' ? srcSec : globalMovieSec
        playheadBus.emit({
          currentSec,
          globalMovieSec,
          sourceSec: srcSec,
          totalSec: tot
        })
        if (sourceTimecodeRef.current && mode === 'source') {
          sourceTimecodeRef.current.textContent = `${formatTimecode(srcSec, fps)} / ${formatTimecode(tot, fps)}`
        }
        if (fsTimecodeRef.current && isFullscreen) {
          fsTimecodeRef.current.textContent = `${formatTimecode(currentSec, fps)} / ${formatTimecode(tot, fps)}`
        }
      },
      [activeShotStart, currentTotalSec, mode, playheadBus, fps, isFullscreen]
    )
    const emitPlayheadRef = useRef(emitPlayhead)
    emitPlayheadRef.current = emitPlayhead

    // 全屏悬浮进度条按需低频同步（仅全屏时触发）
    useEffect(() => {
      if (!isFullscreen) return
      let lastSync = 0
      return playheadBus.subscribe((snap) => {
        const now = performance.now()
        if (now - lastSync > 120) {
          lastSync = now
          setFsSliderSec(snap.currentSec)
        }
      })
    }, [isFullscreen, playheadBus])

    // 同步当前离散播放态给父组件（仅开关、模式、倍速、总时长变化时触发）
    useEffect(() => {
      onPlaybackChange({
        mode,
        playScope: 'movie',
        isPlaying,
        isBuffering: isVideoLoading,
        loopEnabled,
        muted,
        volume,
        playbackRate,
        isFullscreen,
        totalSec: currentTotalSec
      })
      emitPlayhead(currentShotTimeRef.current, sourceTimeSecRef.current)
    }, [
      mode,
      isPlaying,
      isVideoLoading,
      loopEnabled,
      muted,
      volume,
      playbackRate,
      isFullscreen,
      currentTotalSec,
      onPlaybackChange,
      emitPlayhead
    ])

    // 零重渲染多轨音频同步引擎（视频缓冲或标尺拖拽期间自动挂起音频，避免时间冻结导致音频反复重定位卡顿）
    const getLiveGlobalSec = useCallback(() => playheadBus.get().globalMovieSec, [playheadBus])
    useTimelineAudioEngine({
      tracks: audioTracks,
      isPlaying,
      active: mode === 'program',
      suspended: isVideoLoading || isScrubbingAudio,
      globalSec: 0,
      getGlobalSec: getLiveGlobalSec,
      playbackRate,
      masterMuted: muted,
      masterVolume: volume
    })

    const applyMediaProps = useCallback(
      (el: HTMLVideoElement | null, muteOverride?: boolean, volScale = 1) => {
        if (!el) return
        el.playbackRate = playbackRateRef.current
        el.volume = Math.max(0, Math.min(1, volumeRef.current * volScale))
        el.muted = muteOverride !== undefined ? muteOverride : mutedRef.current
      },
      []
    )

    useEffect(() => {
      applyMediaProps(getActiveVideoEl(), muted || videoTrackMuted, videoTrackVolume)
      applyMediaProps(getSlotVideoEl(getStandbySlot()), true, videoTrackVolume)
      applyMediaProps(sourceVideoRef.current)
    }, [
      playbackRate,
      volume,
      muted,
      videoTrackMuted,
      videoTrackVolume,
      activeSlot,
      programVideoUrl,
      mode,
      applyMediaProps,
      getActiveVideoEl,
      getSlotVideoEl,
      getStandbySlot
    ])

    // 双缓冲完成切换：新槽已解码出首帧时原子翻面
    const commitSwapToSlot = useCallback(
      (targetSlot: 0 | 1) => {
        const oldSlot: 0 | 1 = targetSlot === 0 ? 1 : 0
        const oldEl = getSlotVideoEl(oldSlot)
        const newEl = getSlotVideoEl(targetSlot)
        if (!newEl) return

        pendingSwapSlotRef.current = null
        activeSlotRef.current = targetSlot
        setActiveSlot(targetSlot)
        setIsVideoLoading(false)

        if (oldEl) {
          oldEl.pause()
          oldEl.muted = true
        }
        applyMediaProps(
          newEl,
          mutedRef.current || videoTrackMutedRef.current,
          videoTrackVolumeRef.current
        )

        const want = pendingSwapSeekSecRef.current
        if (Math.abs((newEl.currentTime || 0) - want) > 0.04 && newEl.readyState >= 1) {
          newEl.currentTime = want
        }
        if (newEl.videoWidth > 0 && newEl.videoHeight > 0) {
          setNaturalMediaSize({ width: newEl.videoWidth, height: newEl.videoHeight })
        }

        if (wantAutoPlayNextRef.current || isPlayingRef.current) {
          wantAutoPlayNextRef.current = false
          void newEl.play().catch(() => setIsPlaying(false))
        }
      },
      [getSlotVideoEl, applyMediaProps]
    )

    const isProgramMode = mode === 'program'

    // 切换分镜、成片 URL 或返回画面预览时驱动 A/B 乒乓槽无缝加载
    // 注意：通过 emitPlayheadRef 解耦，切换全屏、增删/缩放其他分镜绝不重置当前分镜播放进度
    useEffect(() => {
      const sameShot = Boolean(shot?.id && lastLoadedShotIdRef.current === shot.id)
      lastLoadedShotIdRef.current = shot?.id ?? null

      if (!isProgramMode || !programVideoUrl) {
        pendingSwapSlotRef.current = null
        setIsVideoLoading(false)
        setVideoDecodeError(null)
        videoRefA.current?.pause()
        videoRefB.current?.pause()
        // 卸载双缓冲槽时清空旧 URL 记录，防止下次切到另一镜时旧槽画面闪烁
        if (slotUrlsRef.current[0] || slotUrlsRef.current[1]) {
          slotUrlsRef.current = ['', '']
          setSlotUrls(['', ''])
        }
        if (!programVideoUrl && !sameShot) {
          const localTarget = pendingSeekLocalRef.current ?? 0
          pendingSeekLocalRef.current = null
          pendingVideoSeekRef.current = null
          currentShotTimeRef.current = localTarget
          emitPlayheadRef.current(localTarget, sourceTimeSecRef.current)
        }
        return
      }

      const localTarget =
        pendingSeekLocalRef.current !== null
          ? pendingSeekLocalRef.current
          : sameShot
            ? Math.max(0, Math.min(activeShotDurRef.current, currentShotTimeRef.current))
            : 0
      pendingSeekLocalRef.current = null
      pendingVideoSeekRef.current = null
      currentShotTimeRef.current = localTarget
      setVideoDecodeError(null)
      emitPlayheadRef.current(localTarget, sourceTimeSecRef.current)

      const wantTime = programBaseOffset + localTarget
      const curSlot = activeSlotRef.current
      const otherSlot: 0 | 1 = curSlot === 0 ? 1 : 0
      const urls = slotUrlsRef.current

      // 情况 1：当前激活槽正好已是目标 URL（如无损切分后相邻两镜共享原片，或调整当前镜入点）
      if (urls[curSlot] === programVideoUrl) {
        pendingSwapSlotRef.current = null
        outPointCutoffGuardRef.current = null
        const el = getSlotVideoEl(curSlot)
        if (el) {
          setIsVideoLoading(el.readyState < 2)
          const apply = () => {
            if (!isPlayingRef.current || Math.abs((el.currentTime || 0) - wantTime) > 0.08) {
              el.currentTime = wantTime
            }
            if (wantAutoPlayNextRef.current) {
              wantAutoPlayNextRef.current = false
              void el.play().catch(() => setIsPlaying(false))
            }
          }
          if (el.readyState >= 1) apply()
          else el.addEventListener('loadedmetadata', apply, { once: true })
        }
        return
      }

      // 情况 2：备槽已提前预加载好目标 URL -> 零黑闪瞬间翻面
      if (urls[otherSlot] === programVideoUrl) {
        pendingSwapSeekSecRef.current = wantTime
        const otherEl = getSlotVideoEl(otherSlot)
        if (otherEl && otherEl.readyState >= 2) {
          commitSwapToSlot(otherSlot)
        } else {
          pendingSwapSlotRef.current = otherSlot
          setIsVideoLoading(true)
        }
        return
      }

      // 情况 3：全新 URL -> 若当前激活槽为空直接装载到当前槽，否则装入备槽等待首帧就绪后自动翻面
      if (!urls[curSlot]) {
        pendingSwapSeekSecRef.current = wantTime
        pendingSwapSlotRef.current = curSlot
        setIsVideoLoading(true)
        const nextUrls: [string, string] = [urls[0], urls[1]]
        nextUrls[curSlot] = programVideoUrl
        slotUrlsRef.current = nextUrls
        setSlotUrls(nextUrls)
        return
      }
      pendingSwapSeekSecRef.current = wantTime
      pendingSwapSlotRef.current = otherSlot
      setIsVideoLoading(true)
      const nextUrls: [string, string] = [urls[0], urls[1]]
      nextUrls[otherSlot] = programVideoUrl
      slotUrlsRef.current = nextUrls
      setSlotUrls(nextUrls)
    }, [shot?.id, programVideoUrl, programBaseOffset, isProgramMode, getSlotVideoEl, commitSwapToSlot])

    // 空闲时将下一镜静默预载至备槽
    useEffect(() => {
      if (!nextShotPreloadUrl || pendingSwapSlotRef.current !== null) return
      const standby = getStandbySlot()
      const urls = slotUrlsRef.current
      if (urls[standby] === nextShotPreloadUrl || urls[activeSlotRef.current] === nextShotPreloadUrl) {
        return
      }
      const nextUrls: [string, string] = [urls[0], urls[1]]
      nextUrls[standby] = nextShotPreloadUrl
      slotUrlsRef.current = nextUrls
      setSlotUrls(nextUrls)
    }, [nextShotPreloadUrl, activeSlot, getStandbySlot])

    // 解码器安全防堆积 Seek：若上一帧解码尚未完成则合并目标时间戳，seeked 后立即补齐
    const scheduleVideoSeek = useCallback(
      (el: HTMLVideoElement | null, targetTime: number, isSource = false) => {
        if (!el) return
        const safeTarget = Math.max(
          0,
          Number.isFinite(el.duration) && el.duration > 0
            ? Math.min(el.duration - 0.001, targetTime)
            : targetTime
        )
        const pendingRef = isSource ? pendingSourceSeekRef : pendingVideoSeekRef
        if (el.readyState < 1 || el.seeking) {
          pendingRef.current = safeTarget
          return
        }
        pendingRef.current = null
        if (Math.abs((el.currentTime || 0) - safeTarget) > 0.004) {
          el.currentTime = safeTarget
        }
      },
      []
    )

    const flushPendingVideoSeek = useCallback((el: HTMLVideoElement | null, isSource = false) => {
      if (!el) return
      const pendingRef = isSource ? pendingSourceSeekRef : pendingVideoSeekRef
      const target = pendingRef.current
      if (target === null) return
      pendingRef.current = null
      if (Math.abs((el.currentTime || 0) - target) > 0.004) {
        el.currentTime = target
      }
    }, [])

    // 60fps 零重渲染主时钟
    useEffect(() => {
      if (!isPlaying) return
      let rafId = 0
      let lastTs = performance.now()

      const tick = (now: number) => {
        const dt = Math.min(0.1, (now - lastTs) / 1000)
        lastTs = now

        if (mode === 'source') {
          const sv = sourceVideoRef.current
          if (sv && !sv.paused) {
            sourceTimeSecRef.current = sv.currentTime || 0
            emitPlayhead(currentShotTimeRef.current, sourceTimeSecRef.current)
          }
        } else if (mode === 'program') {
          const v = getActiveVideoEl()
          if (v && programVideoUrl && !v.paused) {
            const rawLocal = (v.currentTime || 0) - programBaseOffset
            const local = Math.max(0, Math.min(activeShotDur, rawLocal))
            if (rawLocal < activeShotDur - 0.1) {
              outPointCutoffGuardRef.current = null
            }
            currentShotTimeRef.current = local
            emitPlayhead(local, sourceTimeSecRef.current)
            if (
              hasOutPointCutoff &&
              rawLocal >= activeShotDur - 0.025 &&
              outPointCutoffGuardRef.current !== `${shot?.id}:${activeShotDur}`
            ) {
              outPointCutoffGuardRef.current = `${shot?.id}:${activeShotDur}`
              handleProgramEndedRef.current()
            }
          } else if (!programVideoUrl) {
            const next = currentShotTimeRef.current + dt * playbackRate
            if (next >= activeShotDur) {
              const nextShot = project?.shots[shotIndex + 1]
              if (nextShot) {
                pendingSeekLocalRef.current = 0
                wantAutoPlayNextRef.current = true
                currentShotTimeRef.current = 0
                const nextStart = shotOffsets.map[nextShot.id]?.start ?? 0
                emitPlayhead(0, sourceTimeSecRef.current, nextStart)
                setActiveShotId(nextShot.id)
              } else if (loopEnabled && project?.shots[0]) {
                currentShotTimeRef.current = 0
                emitPlayhead(0, sourceTimeSecRef.current, 0)
                if (project.shots[0].id !== shot?.id) {
                  pendingSeekLocalRef.current = 0
                  wantAutoPlayNextRef.current = true
                  setActiveShotId(project.shots[0].id)
                }
              } else {
                currentShotTimeRef.current = activeShotDur
                emitPlayhead(activeShotDur, sourceTimeSecRef.current)
                setIsPlaying(false)
              }
            } else {
              currentShotTimeRef.current = next
              emitPlayhead(next, sourceTimeSecRef.current)
            }
          }
        }

        rafId = window.requestAnimationFrame(tick)
      }

      rafId = window.requestAnimationFrame(tick)
      return () => window.cancelAnimationFrame(rafId)
    }, [
      isPlaying,
      mode,
      programVideoUrl,
      programBaseOffset,
      hasOutPointCutoff,
      playbackRate,
      activeShotDur,
      loopEnabled,
      project?.shots,
      shotIndex,
      shot?.id,
      shotOffsets.map,
      setActiveShotId,
      emitPlayhead,
      getActiveVideoEl
    ])

    useEffect(() => {
      const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement))
      document.addEventListener('fullscreenchange', onFsChange)
      return () => document.removeEventListener('fullscreenchange', onFsChange)
    }, [])

    const togglePlay = useCallback(() => {
      if (mode === 'compare') return
      if (mode === 'source') {
        const sv = sourceVideoRef.current
        if (!sv) return
        if (sv.paused) void sv.play().catch(() => {})
        else sv.pause()
        return
      }
      const v = getActiveVideoEl()
      if (!v || !programVideoUrl) {
        setIsPlaying((prev) => !prev)
        return
      }
      if (v.paused) void v.play().catch(() => {})
      else v.pause()
    }, [mode, programVideoUrl, getActiveVideoEl])

    const seekGlobal = useCallback(
      (globalSec: number, isScrubbing = false) => {
        if (isScrubbing) {
          setIsScrubbingAudio(true)
        }
        if (mode === 'source') {
          const clamped = Math.max(0, Math.min(sourceClip?.durationSec || 5, globalSec))
          sourceTimeSecRef.current = clamped
          emitPlayhead(currentShotTimeRef.current, clamped)
          scheduleVideoSeek(sourceVideoRef.current, clamped, true)
          return
        }
        const list = shotOffsets.list
        if (!list.length) return
        const clamped = Math.max(0, Math.min(shotOffsets.total, globalSec))
        let target = list[list.length - 1]
        for (let i = 0; i < list.length; i++) {
          const seg = list[i]
          if (clamped < seg.start + seg.duration - 0.001 || i === list.length - 1) {
            target = seg
            break
          }
        }
        const local = Math.max(0, Math.min(target.duration, clamped - target.start))

        currentShotTimeRef.current = local
        emitPlayhead(local, sourceTimeSecRef.current, target.start)

        if (target.id !== shot?.id) {
          pendingSeekLocalRef.current = local
          wantAutoPlayNextRef.current = isPlaying && !isScrubbing
          setActiveShotId(target.id)
        } else {
          scheduleVideoSeek(getActiveVideoEl(), programBaseOffset + local, false)
        }
      },
      [
        mode,
        sourceClip?.durationSec,
        shotOffsets,
        shot?.id,
        isPlaying,
        setActiveShotId,
        programBaseOffset,
        emitPlayhead,
        scheduleVideoSeek,
        getActiveVideoEl
      ]
    )

    const endScrub = useCallback(() => {
      setIsScrubbingAudio(false)
      if (mode === 'source') {
        flushPendingVideoSeek(sourceVideoRef.current, true)
      } else {
        flushPendingVideoSeek(getActiveVideoEl(), false)
      }
    }, [mode, flushPendingVideoSeek, getActiveVideoEl])

    const stepFrame = useCallback(
      (delta: number) => {
        if (mode === 'compare') return
        const step = 1 / fps
        if (mode === 'source') {
          const sv = sourceVideoRef.current
          if (!sv) return
          sv.pause()
          const next = Math.max(
            0,
            Math.min(sourceClip?.durationSec || 999, sourceTimeSecRef.current + delta * step)
          )
          sourceTimeSecRef.current = next
          sv.currentTime = next
          emitPlayhead(currentShotTimeRef.current, next)
          return
        }
        const v = getActiveVideoEl()
        if (v) v.pause()
        const nextLocal = Math.max(0, Math.min(activeShotDur, currentShotTimeRef.current + delta * step))
        currentShotTimeRef.current = nextLocal
        if (v && programVideoUrl) v.currentTime = programBaseOffset + nextLocal
        emitPlayhead(nextLocal, sourceTimeSecRef.current)
      },
      [fps, mode, sourceClip?.durationSec, programVideoUrl, activeShotDur, programBaseOffset, emitPlayhead, getActiveVideoEl]
    )

    const jumpShot = useCallback(
      (delta: -1 | 1) => {
        if (!project || project.shots.length <= 1) return
        const nextIdx = Math.max(0, Math.min(project.shots.length - 1, shotIndex + delta))
        if (nextIdx !== shotIndex) {
          const nextShot = project.shots[nextIdx]
          pendingSeekLocalRef.current = 0
          wantAutoPlayNextRef.current = isPlaying
          currentShotTimeRef.current = 0
          const nextStart = shotOffsets.map[nextShot.id]?.start ?? 0
          emitPlayhead(0, sourceTimeSecRef.current, nextStart)
          setActiveShotId(nextShot.id)
        }
      },
      [project, shotIndex, isPlaying, shotOffsets.map, setActiveShotId, emitPlayhead]
    )

    const jumpAndPlayShot = useCallback(
      (targetShotId: string) => {
        if (!project) return
        const target = project.shots.find((s) => s.id === targetShotId)
        if (!target) return
        if (mode !== 'program') setMode('program')
        outPointCutoffGuardRef.current = null
        const targetStart = shotOffsets.map[target.id]?.start ?? 0
        currentShotTimeRef.current = 0
        emitPlayhead(0, sourceTimeSecRef.current, targetStart)
        if (target.id !== shot?.id) {
          pendingSeekLocalRef.current = 0
          wantAutoPlayNextRef.current = true
          setActiveShotId(target.id)
          setIsPlaying(true)
        } else {
          const el = getActiveVideoEl()
          if (el && programVideoUrl) {
            el.currentTime = programBaseOffset
            void el.play().catch(() => {})
          } else {
            setIsPlaying(true)
          }
        }
      },
      [
        project,
        mode,
        shot?.id,
        shotOffsets.map,
        programVideoUrl,
        programBaseOffset,
        setActiveShotId,
        emitPlayhead,
        getActiveVideoEl
      ]
    )

    const cycleSpeed = useCallback(() => {
      setPlaybackRate((cur) => {
        const idx = SPEED_STEPS.indexOf(cur)
        return SPEED_STEPS[(idx + 1) % SPEED_STEPS.length]
      })
    }, [])

    const toggleFullscreen = useCallback(() => {
      const el = rootRef.current
      if (!el) return
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {})
      } else {
        void el.requestFullscreen().catch(() => {})
      }
    }, [])

    useImperativeHandle(
      ref,
      () => ({
        togglePlay,
        seekGlobal,
        endScrub,
        stepFrame,
        jumpShot,
        jumpAndPlayShot,
        cycleSpeed,
        toggleLoop: () => setLoopEnabled((v) => !v),
        toggleMute: () => setMuted((v) => !v),
        setVolume: (v: number) => {
          setVolume(v)
          if (v > 0 && muted) setMuted(false)
        },
        toggleFullscreen,
        getCurrentShotTime: () => currentShotTimeRef.current
      }),
      [togglePlay, seekGlobal, endScrub, stepFrame, jumpShot, jumpAndPlayShot, cycleSpeed, toggleFullscreen, muted]
    )

    if (!project || !shot) return null

    const canvasDims = computeCanvasDimensions(
      project.canvas.aspectRatio,
      project.canvas.megapixels,
      project.canvas.customWidth,
      project.canvas.customHeight
    )
    const programDims = naturalMediaSize || canvasDims
    const sourceDims =
      naturalSourceSize ||
      (sourceClip
        ? { width: sourceClip.width || 16, height: sourceClip.height || 9 }
        : canvasDims)

    const programFrame = fitMonitorAspectBox(
      stageSize.width,
      stageSize.height,
      programDims.width,
      programDims.height,
      isFullscreen,
      0,
      1
    )
    const sourceFrame = fitMonitorAspectBox(
      stageSize.width,
      stageSize.height,
      sourceDims.width,
      sourceDims.height,
      isFullscreen,
      40,
      1
    )

    const startStagePan = (e: React.PointerEvent) => {
      if (zoomFactor <= 1 && e.button !== 1) return
      if (e.button !== 0 && e.button !== 1) return
      e.preventDefault()
      const startX = e.clientX
      const startY = e.clientY
      const origX = panOffset.x
      const origY = panOffset.y
      setPanningStage(true)

      const onMove = (ev: PointerEvent) => {
        const limitX = Math.max(40, (programFrame.width * zoomFactor) / 2)
        const limitY = Math.max(40, (programFrame.height * zoomFactor) / 2)
        setPanOffset({
          x: Math.max(-limitX, Math.min(limitX, origX + (ev.clientX - startX))),
          y: Math.max(-limitY, Math.min(limitY, origY + (ev.clientY - startY)))
        })
      }
      const cleanup = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onUp)
        setPanningStage(false)
        if (panCleanupRef.current === cleanup) panCleanupRef.current = null
      }
      const onUp = () => cleanup()
      panCleanupRef.current?.()
      panCleanupRef.current = cleanup
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onUp)
    }

    const isShotPlayable = (s: (typeof project.shots)[number]) =>
      Boolean(getActiveShotTake(s)) ||
      Boolean(sourceClip && (s.mode === 'v2v' || s.mode === 'rv2v' || s.dubMode))

    const handleProgramEnded = () => {
      const activeEl = getActiveVideoEl()
      const nextPlayable = project.shots.slice(shotIndex + 1).find(isShotPlayable)
      if (nextPlayable) {
        outPointCutoffGuardRef.current = null
        pendingSeekLocalRef.current = 0
        wantAutoPlayNextRef.current = true
        setActiveShotId(nextPlayable.id)
      } else if (loopEnabled) {
        const firstPlayable = project.shots.find(isShotPlayable)
        if (firstPlayable && firstPlayable.id !== shot.id) {
          outPointCutoffGuardRef.current = null
          pendingSeekLocalRef.current = 0
          wantAutoPlayNextRef.current = true
          setActiveShotId(firstPlayable.id)
        } else if (activeEl) {
          // 保留 outPointCutoffGuardRef 直到 seeked / rawLocal 回落后自动复位，防止循环边界连续触发多次 seek
          activeEl.currentTime = programBaseOffset
          void activeEl.play().catch(() => {})
        }
      } else {
        outPointCutoffGuardRef.current = null
        activeEl?.pause()
        setIsPlaying(false)
      }
    }
    handleProgramEndedRef.current = handleProgramEnded

    const handleSlotLoadedMetadata = (slot: 0 | 1) => {
      const el = getSlotVideoEl(slot)
      if (!el) return
      if (slot === activeSlotRef.current && el.videoWidth > 0 && el.videoHeight > 0) {
        setNaturalMediaSize({ width: el.videoWidth, height: el.videoHeight })
      }
    }

    const handleSlotReady = (slot: 0 | 1) => {
      const el = getSlotVideoEl(slot)
      const expectedUrl = slotUrlsRef.current[slot]
      // 防止快速切镜时旧视频元素的缓冲事件误翻面
      if (!expectedUrl || (el && el.getAttribute('src') !== expectedUrl)) {
        return
      }
      if (pendingSwapSlotRef.current === slot) {
        setVideoDecodeError(null)
        commitSwapToSlot(slot)
        return
      }
      if (slot === activeSlotRef.current && pendingSwapSlotRef.current === null) {
        setVideoDecodeError(null)
        setIsVideoLoading(false)
      }
    }

    const handleSlotWaiting = (slot: 0 | 1) => {
      if (slot === activeSlotRef.current && pendingSwapSlotRef.current === null && slotUrlsRef.current[slot]) {
        setIsVideoLoading(true)
      }
    }

    const handleSlotPlaying = (slot: 0 | 1) => {
      if (slot === activeSlotRef.current && pendingSwapSlotRef.current === null) {
        setIsVideoLoading(false)
      }
    }

    const handleSlotError = (slot: 0 | 1) => {
      const failedUrl = slotUrlsRef.current[slot]
      // 超分/高码率视频浏览器解码失败时自动降级到服务端 compat=1 兼容预览流
      if (failedUrl && failedUrl.includes('/media?') && !failedUrl.includes('compat=1')) {
        const compatUrl = `${failedUrl}&compat=1`
        const nextUrls: [string, string] = [slotUrlsRef.current[0], slotUrlsRef.current[1]]
        nextUrls[slot] = compatUrl
        slotUrlsRef.current = nextUrls
        setSlotUrls(nextUrls)
        setIsVideoLoading(true)
        return
      }
      if (slot === pendingSwapSlotRef.current) {
        pendingSwapSlotRef.current = null
        setIsVideoLoading(false)
        setVideoDecodeError('当前视频流解码失败，请检查源文件或下载本地查看')
      } else if (slot === activeSlotRef.current) {
        setIsVideoLoading(false)
        setVideoDecodeError('当前视频流解码失败，请检查源文件或下载本地查看')
      }
    }

    const handleSlotTimeUpdate = (slot: 0 | 1) => {
      if (slot !== activeSlotRef.current) return
      const el = getSlotVideoEl(slot)
      if (!el) return
      const rawLocal = (el.currentTime || 0) - programBaseOffset
      const local = Math.max(0, Math.min(activeShotDur, rawLocal))
      if (rawLocal < activeShotDur - 0.1) {
        outPointCutoffGuardRef.current = null
      }
      currentShotTimeRef.current = local
      emitPlayhead(local, sourceTimeSecRef.current)
      if (
        hasOutPointCutoff &&
        !el.paused &&
        rawLocal >= activeShotDur - 0.025 &&
        outPointCutoffGuardRef.current !== `${shot.id}:${activeShotDur}`
      ) {
        outPointCutoffGuardRef.current = `${shot.id}:${activeShotDur}`
        handleProgramEnded()
      }
    }

    const handleCaptureFrame = async (target: 'sharedCast' | 'nextStartFrame' | 'currentStartFrame') => {
      const srcRel =
        mode === 'source' && sourceClip
          ? sourceClip.relPath
          : activeTake?.relPath || (isSourceFallback ? sourceClip?.relPath : '')
      if (!srcRel) return
      const capTime =
        mode === 'source' ? sourceTimeSecRef.current : programBaseOffset + currentShotTimeRef.current
      setBusyAction(true)
      try {
        const res = await telaApi.captureVideoFrame(project.id, srcRel, capTime)
        if (target === 'sharedCast') {
          updateProject((p) => ({
            ...p,
            shared: {
              ...p.shared,
              images: [
                ...p.shared.images,
                {
                  id: createAssetId(),
                  kind: 'image',
                  slotIndex: getNextSlotIndexForProject(p, 'image'),
                  alias: `${shot.title}_截帧`,
                  relPath: res.media.relPath,
                  originalName: res.media.originalName
                }
              ]
            }
          }))
          pushToast('success', '当前帧已保存到剧组图片库')
        } else if (target === 'currentStartFrame') {
          updateActiveShot((s) => ({
            ...s,
            mode: s.mode === 't2v' ? 'i2v' : s.mode,
            startFrame: res.media
          }))
          pushToast('success', '已设为当前分镜首帧')
        } else {
          const nextShot = project.shots[shotIndex + 1]
          if (nextShot) {
            updateProject(
              (p) => ({
                ...p,
                shots: p.shots.map((s) =>
                  s.id === nextShot.id
                    ? { ...s, mode: s.mode === 't2v' ? 'i2v' : s.mode, startFrame: res.media }
                    : s
                )
              }),
              true
            )
            setActiveShotId(nextShot.id)
            pushToast('success', `已截帧设为「${nextShot.title}」首帧`)
          } else {
            const created = {
              ...createEmptyShot(project.shots.length + 1, 'i2v', ''),
              startFrame: res.media
            }
            updateProject((p) => ({ ...p, shots: [...p.shots, created] }), true)
            setActiveShotId(created.id)
            pushToast('success', `已截帧并新建接力分镜「${created.title}」`)
          }
        }
      } catch (err) {
        pushToast('error', String(err))
      } finally {
        setBusyAction(false)
      }
    }

    const handleExtractAudio = async () => {
      const srcRel = mode === 'source' && sourceClip ? sourceClip.relPath : activeTake?.relPath
      if (!srcRel) return
      setBusyAction(true)
      try {
        const res = await telaApi.extractVideoAudio(project.id, srcRel)
        updateProject((p) => ({
          ...p,
          shared: {
            ...p.shared,
            audios: [
              ...p.shared.audios,
              {
                id: createAssetId(),
                kind: 'audio',
                slotIndex: getNextSlotIndexForProject(p, 'audio'),
                alias: `${shot.title}_音轨`,
                relPath: res.media.relPath,
                originalName: res.media.originalName
              }
            ]
          }
        }))
        pushToast('success', '已提取音轨至剧组音频库')
      } catch (err) {
        pushToast('error', String(err))
      } finally {
        setBusyAction(false)
      }
    }

    const handleOpenMaskFromMonitor = async () => {
      if (shot.startFrame?.relPath) {
        onOpenMaskEditor(buildMediaUrl(shot.startFrame.relPath))
        return
      }
      if (activeTake) {
        try {
          const res = await telaApi.captureVideoFrame(
            project.id,
            activeTake.relPath,
            programBaseOffset + currentShotTimeRef.current
          )
          onOpenMaskEditor(res.url)
          return
        } catch (err) {
          pushToast('error', String(err))
          return
        }
      }
      if (sourceClip) {
        try {
          const at = Math.max(0, Number(shot.sourceStartSec ?? 0))
          const res = await telaApi.captureVideoFrame(project.id, sourceClip.relPath, at)
          onOpenMaskEditor(res.url)
          return
        } catch (err) {
          pushToast('error', String(err))
          return
        }
      }
      if (posterUrl) onOpenMaskEditor(posterUrl)
      else pushToast('info', '请先设置首帧、导入源视频或生成样片后再绘制局部蒙版')
    }

    const hasExistingShotWork = project.shots.some(
      (s) => Boolean(s.prompt.trim()) || s.takes.length > 0 || Boolean(s.startFrame) || Boolean(s.endFrame)
    )

    const confirmOrRunReplaceShots = (title: string, description: string, action: () => void | Promise<void>) => {
      if (!hasExistingShotWork) {
        void action()
        return
      }
      setPendingReplaceConfirm({ title, description, action })
    }

    const doEqualSplitSource = () => {
      if (!sourceClip) return
      const count = Math.max(2, Math.min(20, equalSplitCount))
      const segDur = sourceClip.durationSec / count
      const generated = Array.from({ length: count }, (_, i) => ({
        ...createEmptyShot(i + 1, 'v2v', ''),
        durationSec: Math.max(1, Math.min(MAX_SHOT_DURATION_SEC, Number(segDur.toFixed(1)))),
        sourceStartSec: Number((i * segDur).toFixed(2)),
        sourceEndSec: Number(((i + 1) * segDur).toFixed(2)),
        continuityFromPrev: false
      }))
      updateProject((p) => ({ ...p, shots: generated }), true)
      setActiveShotId(generated[0].id)
      setSplitMenuOpen(false)
      setMode('program')
      pushToast('success', `已将源视频等分为 ${count} 个重绘分镜`)
    }

    const handleEqualSplitSource = () => {
      if (!sourceClip) return
      setSplitMenuOpen(false)
      confirmOrRunReplaceShots(
        `确认等分为 ${Math.max(2, Math.min(20, equalSplitCount))} 个重绘分镜？`,
        '此操作将替换当前时间轴上的所有分镜，已有提示词和成片关联将被覆盖（可通过 Ctrl+Z 撤回）。',
        doEqualSplitSource
      )
    }

    const doSplitSourceAtPlayhead = () => {
      if (!sourceClip) return
      const cut = Math.max(0.5, Math.min(sourceClip.durationSec - 0.5, sourceTimeSecRef.current))
      const s1 = {
        ...createEmptyShot(1, 'v2v', ''),
        durationSec: Math.max(1, Math.min(MAX_SHOT_DURATION_SEC, Number(cut.toFixed(1)))),
        sourceStartSec: 0,
        sourceEndSec: Number(cut.toFixed(2)),
        continuityFromPrev: false
      }
      const s2 = {
        ...createEmptyShot(2, 'v2v', ''),
        durationSec: Math.max(
          1,
          Math.min(MAX_SHOT_DURATION_SEC, Number((sourceClip.durationSec - cut).toFixed(1)))
        ),
        sourceStartSec: Number(cut.toFixed(2)),
        sourceEndSec: Number(sourceClip.durationSec.toFixed(2)),
        continuityFromPrev: false
      }
      updateProject((p) => ({ ...p, shots: [s1, s2] }), true)
      setActiveShotId(s1.id)
      setMode('program')
      pushToast('success', `已在 ${cut.toFixed(1)}s 处拆分为两段重绘分镜`)
    }

    const handleSplitSourceAtPlayhead = () => {
      if (!sourceClip) return
      confirmOrRunReplaceShots(
        '确认按播放头拆分为 2 个重绘分镜？',
        '此操作将替换当前时间轴上的所有分镜，已有提示词和成片关联将被覆盖（可通过 Ctrl+Z 撤回）。',
        doSplitSourceAtPlayhead
      )
    }

    const doAutoDetectSource = async () => {
      if (!sourceClip) return
      setDetectingSource(true)
      try {
        const res = await telaApi.detectVideoScenes(sourceClip.relPath, 0.32, 1.5)
        if (!res.segments.length) {
          pushToast('info', '未检测到明显转场切点')
          return
        }
        const generated = res.segments.map((seg, i) => ({
          ...createEmptyShot(i + 1, 'v2v', ''),
          durationSec: Math.max(1, Math.min(MAX_SHOT_DURATION_SEC, Number(seg.durationSec.toFixed(1)))),
          sourceStartSec: seg.startSec,
          sourceEndSec: seg.endSec,
          continuityFromPrev: false
        }))
        updateProject((p) => ({ ...p, shots: generated }), true)
        setActiveShotId(generated[0].id)
        setMode('program')
        pushToast('success', `已智能识别并拆分出 ${generated.length} 个分镜`)
      } catch (err) {
        pushToast('error', String(err))
      } finally {
        setDetectingSource(false)
      }
    }

    const handleAutoDetectSource = () => {
      if (!sourceClip) return
      confirmOrRunReplaceShots(
        '确认智能识别切点并重排分镜？',
        '识别完成后将替换当前时间轴上的所有分镜，已有提示词和成片关联将被覆盖（可通过 Ctrl+Z 撤回）。',
        doAutoDetectSource
      )
    }

    const cycleGuide = () => {
      setGuideMode((g) => (g === 'none' ? 'thirds' : g === 'thirds' ? 'safe' : 'none'))
    }

    const resetViewport = () => {
      setZoomFactor(1)
      setPanOffset({ x: 0, y: 0 })
    }

    const hasVideoForActions = Boolean(
      activeTake || (mode === 'source' && sourceClip) || isSourceFallback
    )
    const zoomLabel = zoomFactor === 1 ? '适配' : `${Math.round(zoomFactor * 100)}%`

    return (
      <section
        ref={rootRef}
        className={cn(
          '@container relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden',
          isFullscreen ? 'bg-[#0b0c0f]' : 'bg-[var(--studio-stage)]'
        )}
      >
        {/* 顶栏：三栏等距居中布局（保证中间标题严格居中且不折行、不带“镜 01”前缀） */}
        {!isFullscreen && (
          <div className="grid h-12 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 overflow-hidden border-b border-[var(--studio-border)] bg-[var(--studio-surface)] px-2.5">
            {/* 左：资产栏折叠 + 模式切换（选中超清/重绘版本时出现「对比」） */}
            <div className="flex min-w-0 items-center gap-1.5 justify-self-start">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant={showAssetBin ? 'secondary' : 'ghost'}
                    size="icon-xs"
                    className="shrink-0"
                    onClick={onToggleAssetBin}
                  >
                    {showAssetBin ? <IconLayoutSidebarLeftCollapse /> : <IconLayoutSidebarLeftExpand />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{showAssetBin ? '收起左侧资产库' : '展开左侧资产库'}</TooltipContent>
              </Tooltip>

              {showModeSwitcher ? (
                <div className="inline-flex shrink-0 items-center rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)] p-0.5 text-[12px] font-medium">
                  <button
                    type="button"
                    onClick={() => setMode('program')}
                    title="画面预览"
                    className={cn(
                      'inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 transition cursor-pointer',
                      mode === 'program'
                        ? 'bg-[var(--studio-surface)] font-semibold text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    <IconMovie className="size-3.5 shrink-0" />
                    <span className="hidden @[400px]:inline">画面预览</span>
                  </button>

                  {compareInfo && (
                    <button
                      type="button"
                      onClick={() => setMode('compare')}
                      title={`前后对比：${compareInfo.leftLabel} vs ${compareInfo.rightLabel}`}
                      className={cn(
                        'inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 transition cursor-pointer',
                        mode === 'compare'
                          ? 'bg-[var(--studio-primary)] font-semibold text-[var(--studio-primary-ink)] shadow-xs'
                          : 'text-[var(--studio-accent)] hover:bg-[var(--studio-surface)]/70'
                      )}
                    >
                      <IconColumns className="size-3.5 shrink-0" />
                      <span className="hidden @[400px]:inline">对比</span>
                    </button>
                  )}

                  {showSourceTab && (
                    <button
                      type="button"
                      onClick={() => setMode('source')}
                      title="查看源视频"
                      className={cn(
                        'inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 transition cursor-pointer',
                        mode === 'source'
                          ? 'bg-[var(--studio-surface)] font-semibold text-foreground shadow-xs'
                          : 'text-muted-foreground hover:text-foreground'
                      )}
                    >
                      <IconVideo className="size-3.5 shrink-0" />
                      <span className="hidden @[400px]:inline">源视频</span>
                    </button>
                  )}
                </div>
              ) : (
                <span className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[12.5px] font-semibold text-foreground">
                  <IconMovie className="size-3.5 shrink-0 text-[var(--studio-accent)]" />
                  <span className="hidden @[360px]:inline">画面预览</span>
                </span>
              )}
            </div>

            {/* 中：严格居中的分镜标题（去除“镜 01”前缀） */}
            <div className="hidden min-w-0 max-w-[180px] @[540px]:max-w-[280px] @[760px]:max-w-[380px] @[960px]:max-w-[480px] items-center justify-center gap-1.5 overflow-hidden text-[13px] justify-self-center @[400px]:flex">
              {mode !== 'source' && (
                <>
                  <span className="min-w-0 truncate font-semibold text-foreground" title={shot.title}>
                    {shot.title}
                  </span>
                  {mode === 'program' && isSourceFallback && (
                    <Badge variant="warning" className="shrink-0 whitespace-nowrap px-1.5 py-0 text-[10.5px]">
                      源片预演
                    </Badge>
                  )}
                  {mode === 'program' && activeTake?.wallMs && (
                    <Badge
                      variant="success"
                      className="hidden @[860px]:inline-flex shrink-0 whitespace-nowrap px-1.5 py-0 font-mono text-[10.5px] tabular-nums"
                    >
                      {(activeTake.wallMs / 1000).toFixed(1)}s
                    </Badge>
                  )}
                </>
              )}
            </div>

            {/* 右：审片与画面工具 */}
            <div className="flex min-w-0 items-center justify-end gap-1 justify-self-end">
              <div className="hidden @[660px]:flex items-center gap-1 shrink-0">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant={guideMode !== 'none' ? 'accent' : 'ghost'}
                      size="icon-xs"
                      className="shrink-0"
                      onClick={cycleGuide}
                    >
                      <IconGridDots />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>
                    {guideMode === 'none'
                      ? '构图辅助线'
                      : guideMode === 'thirds'
                        ? '九宫格（点击切换安全框）'
                        : '安全框（点击关闭）'}
                  </TooltipContent>
                </Tooltip>

                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant={zoomFactor !== 1 ? 'accent' : 'ghost'}
                      size="xs"
                      className="shrink-0 whitespace-nowrap px-2 font-mono text-[11.5px] gap-1"
                      title="画面缩放比例（支持 Ctrl+滚轮）"
                    >
                      <IconZoomIn className="size-3.5 shrink-0" />
                      <span>{zoomLabel}</span>
                      <IconChevronDown className="size-3 opacity-65 shrink-0" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-36">
                    {ZOOM_PRESETS.map((z) => (
                      <DropdownMenuItem
                        key={z.value}
                        onClick={() => {
                          setZoomFactor(z.value)
                          if (z.value <= 1) setPanOffset({ x: 0, y: 0 })
                        }}
                      >
                        <span
                          className={cn(
                            'font-mono',
                            zoomFactor === z.value && 'font-bold text-[var(--studio-accent)]'
                          )}
                        >
                          {z.label}
                        </span>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>

                {hasVideoForActions && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="secondary"
                        size="xs"
                        disabled={busyAction}
                        className="shrink-0 whitespace-nowrap rounded-full"
                      >
                        <IconCamera />
                        <span className="hidden @[860px]:inline">截帧</span>
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-56">
                      <DropdownMenuItem onClick={() => void handleCaptureFrame('nextStartFrame')}>
                        <IconArrowRightCircle className="text-[var(--studio-accent)]" />
                        设为下一镜首帧
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => void handleCaptureFrame('sharedCast')}>
                        <IconPhoto className="text-emerald-500" />
                        存入剧组图片库
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onClick={() => void handleCaptureFrame('currentStartFrame')}>
                        <IconPhoto className="text-muted-foreground" />
                        设为本镜首帧
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}

                {hasVideoForActions && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        disabled={busyAction}
                        className="shrink-0"
                        onClick={handleExtractAudio}
                      >
                        <IconMusic />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>提取当前视频音轨至音频库</TooltipContent>
                  </Tooltip>
                )}

                {activeTake &&
                  mode === 'program' &&
                  (doctor?.inventory.hasRelayvsr ||
                    doctor?.inventory.hasRelayvsrX4 ||
                    doctor?.inventory.hasSeedvr2 ||
                    doctor?.inventory.hasSeedvr23b ||
                    doctor?.inventory.hasSeedvr27b) && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="secondary"
                          size="xs"
                          disabled={Boolean(isRendering)}
                          className="shrink-0 whitespace-nowrap rounded-full"
                        >
                          <IconSparkles className="text-[var(--studio-accent)]" />
                          <span>超清放大</span>
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-48">
                        {doctor?.inventory.hasRelayvsr && (
                          <DropdownMenuItem
                            onClick={() => void upscaleTake(shot.id, activeTake.id, 'relayvsr')}
                          >
                            RelayVSR 极速 2x
                          </DropdownMenuItem>
                        )}
                        {doctor?.inventory.hasRelayvsrX4 && (
                          <DropdownMenuItem
                            onClick={() => void upscaleTake(shot.id, activeTake.id, 'relayvsr-x4')}
                          >
                            RelayVSR 极速 4x
                          </DropdownMenuItem>
                        )}
                        {(doctor?.inventory.hasSeedvr23b || doctor?.inventory.hasSeedvr2) && (
                          <DropdownMenuItem
                            onClick={() => void upscaleTake(shot.id, activeTake.id, 'seedvr2')}
                          >
                            SeedVR2 3B 质感 2x
                          </DropdownMenuItem>
                        )}
                        {doctor?.inventory.hasSeedvr27b && (
                          <DropdownMenuItem
                            onClick={() => void upscaleTake(shot.id, activeTake.id, 'seedvr2-7b')}
                          >
                            SeedVR2 7B Sharp 2x
                          </DropdownMenuItem>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}

                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant={shot.maskRelPath ? 'destructive' : 'ghost'}
                      size="xs"
                      className="shrink-0 whitespace-nowrap"
                      onClick={handleOpenMaskFromMonitor}
                    >
                      <IconBrush />
                      <span className="hidden @[960px]:inline">{shot.maskRelPath ? '已设蒙版' : '蒙版'}</span>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>绘制局部重绘蒙版</TooltipContent>
                </Tooltip>
              </div>

              {/* 窄宽收拢菜单 */}
              <div className="flex @[660px]:hidden items-center gap-1 shrink-0">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon-xs" title="审片与画面工具">
                      <IconDots />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-52">
                    <DropdownMenuItem onClick={cycleGuide}>
                      <IconGridDots className={cn(guideMode !== 'none' && 'text-[var(--studio-accent)]')} />
                      构图线：{guideMode === 'none' ? '关' : guideMode === 'thirds' ? '九宫格' : '安全框'}
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={resetViewport}>
                      <IconMaximize className="text-muted-foreground" />
                      画面缩放：{zoomLabel}（点此适配）
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    {hasVideoForActions && (
                      <>
                        <DropdownMenuItem
                          disabled={busyAction}
                          onClick={() => void handleCaptureFrame('nextStartFrame')}
                        >
                          <IconArrowRightCircle className="text-[var(--studio-accent)]" />
                          截帧设为下一镜首帧
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          disabled={busyAction}
                          onClick={() => void handleCaptureFrame('sharedCast')}
                        >
                          <IconPhoto className="text-emerald-500" />
                          截帧存入剧组图片库
                        </DropdownMenuItem>
                        <DropdownMenuItem disabled={busyAction} onClick={handleExtractAudio}>
                          <IconMusic className="text-amber-500" />
                          提取音轨至音频库
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                      </>
                    )}
                    <DropdownMenuItem onClick={handleOpenMaskFromMonitor}>
                      <IconBrush className={cn(shot.maskRelPath && 'text-rose-500')} />
                      {shot.maskRelPath ? '编辑局部重绘蒙版' : '绘制局部重绘蒙版'}
                    </DropdownMenuItem>
                    {activeTake && mode === 'program' && (
                      <>
                        {doctor?.inventory.hasRelayvsr && (
                          <DropdownMenuItem
                            disabled={Boolean(isRendering)}
                            onClick={() => void upscaleTake(shot.id, activeTake.id, 'relayvsr')}
                          >
                            <IconSparkles className="text-[var(--studio-accent)]" />
                            RelayVSR 2x 超清
                          </DropdownMenuItem>
                        )}
                        {doctor?.inventory.hasRelayvsrX4 && (
                          <DropdownMenuItem
                            disabled={Boolean(isRendering)}
                            onClick={() => void upscaleTake(shot.id, activeTake.id, 'relayvsr-x4')}
                          >
                            <IconSparkles className="text-[var(--studio-accent)]" />
                            RelayVSR 4x 超清
                          </DropdownMenuItem>
                        )}
                        {(doctor?.inventory.hasSeedvr23b || doctor?.inventory.hasSeedvr2) && (
                          <DropdownMenuItem
                            disabled={Boolean(isRendering)}
                            onClick={() => void upscaleTake(shot.id, activeTake.id, 'seedvr2')}
                          >
                            <IconSparkles className="text-[var(--studio-accent)]" />
                            SeedVR2 3B 超清
                          </DropdownMenuItem>
                        )}
                        {doctor?.inventory.hasSeedvr27b && (
                          <DropdownMenuItem
                            disabled={Boolean(isRendering)}
                            onClick={() => void upscaleTake(shot.id, activeTake.id, 'seedvr2-7b')}
                          >
                            <IconSparkles className="text-[var(--studio-accent)]" />
                            SeedVR2 7B Sharp 超清
                          </DropdownMenuItem>
                        )}
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant={showInspector ? 'secondary' : 'ghost'}
                    size="icon-xs"
                    className="shrink-0"
                    onClick={onToggleInspector}
                  >
                    {showInspector ? <IconLayoutSidebarRightCollapse /> : <IconLayoutSidebarRightExpand />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{showInspector ? '收起右侧属性栏' : '展开右侧属性栏'}</TooltipContent>
              </Tooltip>
            </div>
          </div>
        )}

        {/* 主审片舞台：完全复刻 pixlab-web-ui 广播级直角画框（无圆角、零裁切、零中心遮挡） */}
        <div
          ref={stageRef}
          onPointerDown={startStagePan}
          className={cn(
            'relative flex min-h-0 flex-1 items-center justify-center overflow-hidden select-none',
            isFullscreen ? 'bg-[#0b0c0f]' : 'studio-stage-bg',
            zoomFactor > 1 ? (panningStage ? 'cursor-grabbing' : 'cursor-grab') : ''
          )}
        >
          {/* 渲染失败浮窗 */}
          {liveJob?.status === 'failed' && liveJob.error && (
            <div className="absolute left-4 right-4 top-3.5 z-30 flex items-start justify-between gap-3 rounded-xl border border-rose-500/35 bg-[var(--studio-surface)]/95 px-4 py-3 shadow-xl backdrop-blur-md">
              <div className="text-sm leading-relaxed text-foreground break-all">
                <span className="mr-1.5 font-semibold text-rose-600 dark:text-rose-400">渲染失败：</span>
                {liveJob.error}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button variant="accent" size="sm" onClick={() => void runShot(shot.id)}>
                  重试
                </Button>
                <Button variant="ghost" size="sm" onClick={() => clearJobError(shot.id)}>
                  关闭
                </Button>
              </div>
            </div>
          )}

          {/* MODE 1: 前后对比视图（仅选中超清放大 / 视频重绘 / 蒙版重绘 / ControlNet 版本时可用） */}
          {mode === 'compare' && compareInfo && activeTake ? (
            <div
              onPointerDown={(e) => e.stopPropagation()}
              className="flex size-full items-center justify-center p-2.5"
            >
              <BeforeAfterSlider
                key={`${activeTake.id}:${compareInfo.sourceRelPath}`}
                kind="video"
                leftKind={compareInfo.leftKind}
                rightKind="video"
                leftUrl={
                  compareInfo.leftKind === 'image'
                    ? buildMediaUrl(compareInfo.sourceRelPath)
                    : buildVideoPreviewUrl(compareInfo.sourceRelPath)
                }
                rightUrl={buildVideoPreviewUrl(
                  activeTake.relPath,
                  activeTake.width,
                  activeTake.height
                )}
                leftLabel={compareInfo.leftLabel}
                rightLabel={compareInfo.rightLabel}
                muted={muted}
                rounded={false}
              />
            </div>
          ) : mode === 'source' && sourceClip ? (
            /* MODE 2: 源视频监看与拆镜（直角广播画框） */
            <div className="flex size-full flex-col items-center justify-center gap-2 overflow-hidden py-1.5">
              <div className="flex min-h-8 shrink-0 flex-wrap items-center justify-center gap-1.5 px-2">
                <Badge variant="secondary" className="font-mono text-xs">
                  源片 · {sourceClip.width}×{sourceClip.height} ·{' '}
                  <span ref={sourceTimecodeRef}>
                    {formatTimecode(sourceTimeSecRef.current, fps)} / {formatTimecode(sourceClip.durationSec, fps)}
                  </span>
                </Badge>
                <Button variant="secondary" size="xs" className="rounded-full" onClick={handleSplitSourceAtPlayhead}>
                  <IconScissors className="size-3.5 text-[var(--studio-accent)]" />
                  在当前播放头拆为 2 镜
                </Button>
                <Popover open={splitMenuOpen} onOpenChange={setSplitMenuOpen}>
                  <PopoverTrigger asChild>
                    <Button variant="secondary" size="xs" className="rounded-full">
                      <IconCut className="size-3.5" />
                      均分
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-60 flex flex-col gap-3">
                    <div className="text-sm font-semibold">将源视频均匀拆分</div>
                    <div className="grid grid-cols-4 gap-1.5">
                      {[2, 3, 4, 6].map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() => setEqualSplitCount(n)}
                          className={cn(
                            'rounded-lg py-1.5 text-xs font-semibold cursor-pointer',
                            equalSplitCount === n
                              ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]'
                              : 'bg-[var(--studio-surface-2)] text-muted-foreground'
                          )}
                        >
                          {n} 段
                        </button>
                      ))}
                    </div>
                    <Button size="sm" onClick={handleEqualSplitSource}>
                      确认拆分为 {equalSplitCount} 个分镜
                    </Button>
                  </PopoverContent>
                </Popover>
                <Button
                  variant="accent"
                  size="xs"
                  className="rounded-full"
                  disabled={detectingSource}
                  onClick={() => void handleAutoDetectSource()}
                >
                  {detectingSource ? <IconLoader2 className="animate-spin" /> : <IconWand />}
                  智能识别切点
                </Button>
              </div>

              <div
                style={{ width: sourceFrame.width, height: sourceFrame.height }}
                className="group/source relative shrink-0 overflow-hidden bg-black shadow-2xl"
              >
                <video
                  ref={sourceVideoRef}
                  src={buildMediaUrl(sourceClip.relPath)}
                  muted={muted}
                  playsInline
                  onClick={togglePlay}
                  onDoubleClick={toggleFullscreen}
                  onLoadedMetadata={(e) => {
                    const v = e.currentTarget
                    if (v.videoWidth > 0 && v.videoHeight > 0) {
                      setNaturalSourceSize({ width: v.videoWidth, height: v.videoHeight })
                    }
                  }}
                  onPlay={() => setIsPlaying(true)}
                  onPause={() => setIsPlaying(false)}
                  onSeeked={() => flushPendingVideoSeek(sourceVideoRef.current, true)}
                  onTimeUpdate={(e) => {
                    sourceTimeSecRef.current = e.currentTarget.currentTime || 0
                    emitPlayhead(currentShotTimeRef.current, sourceTimeSecRef.current)
                  }}
                  className="block size-full cursor-pointer object-contain"
                />
                {!isFullscreen && (
                  <button
                    type="button"
                    className="pointer-events-none absolute bottom-3 left-3 z-20 flex size-9 items-center justify-center rounded-full border border-white/15 bg-black/65 text-white opacity-0 shadow-lg backdrop-blur-md transition-opacity duration-150 hover:bg-black/85 group-hover/source:pointer-events-auto group-hover/source:opacity-100 cursor-pointer"
                    title={isPlaying ? '暂停 (空格)' : '播放 (空格)'}
                    onClick={(e) => {
                      e.stopPropagation()
                      togglePlay()
                    }}
                  >
                    {isPlaying ? (
                      <IconPlayerPause className="size-4.5" />
                    ) : (
                      <IconPlayerPlay className="size-4.5 translate-x-[1px]" />
                    )}
                  </button>
                )}
              </div>
            </div>
          ) : (
            /* MODE 3: 广播级直角成片 / 实时预览 / 静态画布监视器（与 pixlab-web-ui 一致，无圆角） */
            <div
              className={cn(
                'relative flex items-center justify-center',
                !panningStage && 'transition-transform duration-150 ease-out'
              )}
              style={{
                transform:
                  zoomFactor !== 1 || panOffset.x !== 0 || panOffset.y !== 0
                    ? `translate3d(${panOffset.x}px, ${panOffset.y}px, 0) scale(${zoomFactor})`
                    : undefined
              }}
            >
              {programVideoUrl ? (
                <MonitorDoubleBufferPlayer
                  boxStyle={{ width: programFrame.width, height: programFrame.height }}
                  videoRefA={videoRefA}
                  videoRefB={videoRefB}
                  slotUrls={slotUrls}
                  activeSlot={activeSlot}
                  muted={muted || videoTrackMuted}
                  isPlaying={isPlaying}
                  isLoading={isVideoLoading}
                  isFullscreen={isFullscreen}
                  guideMode={guideMode}
                  onSlotLoadedMetadata={handleSlotLoadedMetadata}
                  onSlotLoadedData={handleSlotReady}
                  onSlotTimeUpdate={handleSlotTimeUpdate}
                  onSlotEnded={(slot) => {
                    if (activeSlotRef.current === slot) handleProgramEnded()
                  }}
                  onSlotPlay={(slot) => {
                    if (activeSlotRef.current === slot) setIsPlaying(true)
                  }}
                  onSlotPause={(slot) => {
                    if (activeSlotRef.current === slot) setIsPlaying(false)
                  }}
                  onSlotSeeked={(slot) => {
                    if (activeSlotRef.current === slot) {
                      const el = slot === 0 ? videoRefA.current : videoRefB.current
                      if (el && (el.currentTime || 0) - programBaseOffset < activeShotDur - 0.1) {
                        outPointCutoffGuardRef.current = null
                      }
                      flushPendingVideoSeek(el, false)
                    }
                  }}
                  onSlotWaiting={handleSlotWaiting}
                  onSlotPlaying={handleSlotPlaying}
                  onSlotError={handleSlotError}
                  onVideoClick={() => {
                    if (zoomFactor <= 1) togglePlay()
                  }}
                  onVideoDoubleClick={() => {
                    if (zoomFactor !== 1) resetViewport()
                    else toggleFullscreen()
                  }}
                  onHoverPlayToggle={togglePlay}
                />
              ) : (
                <div
                  style={{ width: programFrame.width, height: programFrame.height }}
                  onDoubleClick={() => {
                    if (zoomFactor !== 1) resetViewport()
                    else toggleFullscreen()
                  }}
                  className={cn(
                    'relative flex shrink-0 items-center justify-center overflow-hidden',
                    isFullscreen
                      ? 'bg-[#1a1c21] ring-1 ring-white/10'
                      : 'bg-[var(--studio-surface)] ring-1 ring-[var(--studio-border)] shadow-sm'
                  )}
                >
                  {isRendering && liveJob.previewUrl ? (
                    <StudioImage
                      src={liveJob.previewUrl}
                      fallbackLabel="实时预览刷新中"
                      allowRetry={false}
                      alt="实时预览"
                      className="block size-full bg-black object-contain"
                    />
                  ) : posterUrl ? (
                    <StudioImage
                      src={posterUrl}
                      fallbackLabel="参考帧加载失败"
                      alt=""
                      className="block size-full object-contain"
                      onLoad={(e) => {
                        const img = e.currentTarget
                        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                          setNaturalMediaSize({ width: img.naturalWidth, height: img.naturalHeight })
                        }
                      }}
                    />
                  ) : (
                    <div className="flex flex-col items-center justify-center gap-3 px-6 text-center">
                      <div
                        className={cn(
                          'flex size-12 items-center justify-center rounded-2xl',
                          isFullscreen
                            ? 'bg-white/8 text-white/65'
                            : 'bg-[var(--studio-surface-2)] text-muted-foreground'
                        )}
                      >
                        {isRendering ? (
                          <IconLoader2 className="size-6 animate-spin text-blue-500" />
                        ) : (
                          <IconSparkles className="size-6" />
                        )}
                      </div>
                      <div
                        className={cn(
                          'text-[15px] font-semibold',
                          isFullscreen ? 'text-white/90' : 'text-foreground'
                        )}
                      >
                        {isRendering ? '正在渲染本镜视频…' : shot.title}
                      </div>
                      {!isRendering && (
                        <>
                          <p
                            className={cn(
                              'line-clamp-3 max-w-md text-[13px] leading-relaxed',
                              isFullscreen ? 'text-white/60' : 'text-muted-foreground'
                            )}
                          >
                            {shot.prompt || '在右侧填写画面描述、上传首帧图或 @ 引用角色素材'}
                          </p>
                          <Button
                            variant={isFullscreen ? 'secondary' : 'default'}
                            size="sm"
                            className="mt-1 rounded-full px-4"
                            onClick={() => void runShot(shot.id)}
                          >
                            <IconSparkles />
                            生成本镜
                          </Button>
                        </>
                      )}
                    </div>
                  )}

                  <MonitorGuideOverlay mode={guideMode} />
                </div>
              )}
            </div>
          )}

          {/* 全屏悬浮自动隐藏走带条（复用共享组件） */}
          {isFullscreen && (
            <MonitorFullscreenBar
              isPlaying={isPlaying}
              currentSec={fsSliderSec}
              totalSec={currentTotalSec}
              fps={fps}
              muted={muted}
              timecodeRef={fsTimecodeRef}
              onTogglePlay={togglePlay}
              onSeek={(v) => {
                setFsSliderSec(v)
                seekGlobal(v, true)
              }}
              onSeekCommit={() => endScrub()}
              onToggleMute={() => setMuted((v) => !v)}
              onExitFullscreen={toggleFullscreen}
            />
          )}

          {/* 缩放或平移后的一键复位角标 */}
          {mode === 'program' && !isFullscreen && (zoomFactor !== 1 || panOffset.x !== 0 || panOffset.y !== 0) && (
            <button
              type="button"
              onClick={resetViewport}
              className="absolute bottom-3 right-3 z-20 inline-flex items-center gap-1.5 rounded-full border border-[var(--studio-border-strong)] bg-[var(--studio-surface)]/92 px-3 py-1 text-xs font-semibold text-foreground shadow-lg backdrop-blur-md hover:bg-[var(--studio-surface)] cursor-pointer"
            >
              <IconMaximize className="size-3.5 text-[var(--studio-accent)]" />
              <span>{Math.round(zoomFactor * 100)}% · 重置适配</span>
            </button>
          )}

          {/* 视频解码错误提示条 */}
          {videoDecodeError && mode === 'program' && programVideoUrl && (
            <div className="absolute bottom-3 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2.5 rounded-full border border-amber-500/40 bg-[var(--studio-surface)]/95 px-4 py-1.5 text-xs font-medium text-amber-700 shadow-xl backdrop-blur-md dark:text-amber-300">
              <span>{videoDecodeError}</span>
              <button
                type="button"
                onClick={() => setVideoDecodeError(null)}
                className="text-muted-foreground hover:text-foreground cursor-pointer"
              >
                关闭
              </button>
            </div>
          )}

          {/* 非阻塞悬浮实时渲染 HUD */}
          {isRendering && (
            <div className="absolute right-3.5 top-3.5 z-30 flex w-76 items-center gap-3 rounded-2xl border border-blue-500/35 bg-black/85 p-2.5 text-white shadow-2xl backdrop-blur-md">
              {liveJob.previewUrl ? (
                <img
                  src={liveJob.previewUrl}
                  alt=""
                  className="h-12 w-20 shrink-0 rounded-lg border border-white/10 bg-black object-cover"
                />
              ) : (
                <div className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-blue-500/20 text-blue-400">
                  <IconLoader2 className="size-5.5 animate-spin" />
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                  <span className="truncate">{liveJob.shotTitle}</span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="font-mono tabular-nums text-blue-400">{liveJob.progress}%</span>
                    <button
                      type="button"
                      title="停止生成"
                      onClick={() => void cancelRender()}
                      className="flex size-5.5 items-center justify-center rounded-full bg-rose-600/85 text-white transition hover:bg-rose-500 cursor-pointer"
                    >
                      <IconPlayerStop className="size-3 fill-current" />
                    </button>
                  </div>
                </div>
                <div className="mt-0.5 truncate text-[11px] text-white/75">
                  {liveJob.phaseLabel} · {liveJob.elapsedS.toFixed(1)}s
                </div>
                <Progress value={Math.max(4, liveJob.progress)} className="mt-1.5 h-1.5 bg-white/15" />
              </div>
            </div>
          )}
        </div>

        <Dialog
          open={Boolean(pendingReplaceConfirm)}
          onOpenChange={(v) => {
            if (!v) setPendingReplaceConfirm(null)
          }}
        >
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>{pendingReplaceConfirm?.title}</DialogTitle>
              <DialogDescription>{pendingReplaceConfirm?.description}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="secondary" onClick={() => setPendingReplaceConfirm(null)}>
                取消
              </Button>
              <Button
                variant="destructive"
                onClick={() => {
                  const act = pendingReplaceConfirm?.action
                  setPendingReplaceConfirm(null)
                  if (act) void act()
                }}
              >
                确认覆盖拆分
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </section>
    )
  }
)

DirectorMonitorStage.displayName = 'DirectorMonitorStage'
