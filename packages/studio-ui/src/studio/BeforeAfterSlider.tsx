import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  Columns2,
  ImageOff,
  Loader2,
  MoveHorizontal,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  ZoomIn,
  ZoomOut
} from 'lucide-react'
import { VideoTransportBar } from './VideoTransportBar'

export type CompareViewMode = 'curtain' | 'split'

export interface BeforeAfterSliderProps {
  leftUrl: string
  rightUrl: string
  leftLabel: string
  rightLabel: string
  kind: 'video' | 'image'
  /** 可选：左右两侧分别指定媒体类型（例如左侧为 ControlNet/蒙版参考图，右侧为生成视频） */
  leftKind?: 'video' | 'image'
  rightKind?: 'video' | 'image'
  muted?: boolean
  /** 默认直角广播审片画框（false），显式开启圆角时传 true */
  rounded?: boolean
  /** 默认对比模式：curtain（卷帘叠加）或 split（中线分屏并排） */
  defaultMode?: CompareViewMode
}

const MIN_ZOOM = 1
const MAX_ZOOM = 8
const FRAME_STEP_SEC = 1 / 24

function appendCompatParam(url: string): string {
  if (!url || !url.includes('/media?') || url.includes('compat=1')) return url
  return `${url}&compat=1`
}

function isInteractiveKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return true
  return Boolean(
    target.closest(
      'button, input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="switch"], [role="checkbox"], [role="menuitem"], [role="option"]'
    )
  )
}

function isBlockedByModal(container: HTMLElement | null): boolean {
  if (typeof document === 'undefined') return false
  const dialogs = Array.from(
    document.querySelectorAll<HTMLElement>(
      '[role="dialog"]:not([data-state="closed"]), [role="alertdialog"]:not([data-state="closed"])'
    )
  )
  if (dialogs.length === 0) return false
  if (!container) return true
  const ownDialog = container.closest<HTMLElement>('[role="dialog"], [role="alertdialog"]')
  if (!ownDialog) return true
  return dialogs[dialogs.length - 1] !== ownDialog
}

function clampPan(
  panX: number,
  panY: number,
  zoom: number,
  paneWidth: number,
  paneHeight: number
): { x: number; y: number } {
  if (zoom <= 1.001) return { x: 0, y: 0 }
  const maxX = Math.max(0, ((zoom - 1) * paneWidth) / 2)
  const maxY = Math.max(0, ((zoom - 1) * paneHeight) / 2)
  return {
    x: Math.max(-maxX, Math.min(maxX, panX)),
    y: Math.max(-maxY, Math.min(maxY, panY))
  }
}

const COMPARE_MODE_STORAGE_KEY = 'tela-studio:compare-mode:v1'

function readSavedCompareMode(fallback: CompareViewMode): CompareViewMode {
  if (typeof window === 'undefined') return fallback
  try {
    const raw = window.localStorage.getItem(COMPARE_MODE_STORAGE_KEY)
    if (raw === 'curtain' || raw === 'split') return raw
  } catch {
    // ignore
  }
  return fallback
}

export const BeforeAfterSlider: React.FC<BeforeAfterSliderProps> = ({
  leftUrl,
  rightUrl,
  leftLabel,
  rightLabel,
  kind,
  leftKind: leftKindProp,
  rightKind: rightKindProp,
  muted = false,
  rounded = false,
  defaultMode = 'curtain'
}) => {
  const effectiveLeftKind = leftKindProp ?? kind
  const effectiveRightKind = rightKindProp ?? kind
  const leftIsVideo = effectiveLeftKind === 'video'
  const rightIsVideo = effectiveRightKind === 'video'
  const hasVideo = leftIsVideo || rightIsVideo
  const stageRef = useRef<HTMLDivElement | null>(null)
  const leftVidRef = useRef<HTMLVideoElement | null>(null)
  const rightVidRef = useRef<HTMLVideoElement | null>(null)

  const [mode, setMode] = useState<CompareViewMode>(() => readSavedCompareMode(defaultMode))

  useEffect(() => {
    try {
      window.localStorage.setItem(COMPARE_MODE_STORAGE_KEY, mode)
    } catch {
      // ignore
    }
  }, [mode])
  const [split, setSplit] = useState(50)
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const [isPanning, setIsPanning] = useState(false)

  // 视频播放与防黑屏兼容降级状态
  const [leftSrc, setLeftSrc] = useState(leftUrl)
  const [rightSrc, setRightSrc] = useState(rightUrl)
  const [leftCompatFallback, setLeftCompatFallback] = useState(false)
  const [rightCompatFallback, setRightCompatFallback] = useState(false)
  const [leftReady, setLeftReady] = useState(false)
  const [rightReady, setRightReady] = useState(false)
  const [leftWaiting, setLeftWaiting] = useState(false)
  const [rightWaiting, setRightWaiting] = useState(false)
  const [leftErr, setLeftErr] = useState(false)
  const [rightErr, setRightErr] = useState(false)
  const [imgRetrySeq, setImgRetrySeq] = useState(0)

  const [wantPlay, setWantPlay] = useState(true)
  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [isMuted, setIsMuted] = useState(muted)
  const [playbackRate, setPlaybackRate] = useState<0.5 | 1>(1)
  const [isScrubbing, setIsScrubbing] = useState(false)
  const scrubbingRef = useRef(false)

  // 指针拖拽状态（区分卷帘滑块拖动与画面平移拖动）
  const dragActionRef = useRef<
    | null
    | { type: 'curtain' }
    | { type: 'pan'; startX: number; startY: number; origX: number; origY: number }
  >(null)

  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  const panRef = useRef(pan)
  panRef.current = pan
  const modeRef = useRef(mode)
  modeRef.current = mode

  // URL 变化时重置流状态
  useEffect(() => {
    setLeftSrc(leftUrl)
    setLeftCompatFallback(false)
    setLeftReady(false)
    setLeftWaiting(false)
    setLeftErr(false)
    setImgRetrySeq(0)
    setCurrentTime(0)
    setDuration(0)
    setWantPlay(true)
    setIsPlaying(false)
    setIsScrubbing(false)
    scrubbingRef.current = false
    setZoom(1)
    setPan({ x: 0, y: 0 })
  }, [leftUrl])

  useEffect(() => {
    setRightSrc(rightUrl)
    setRightCompatFallback(false)
    setRightReady(false)
    setRightWaiting(false)
    setRightErr(false)
    setImgRetrySeq(0)
    setCurrentTime(0)
    setDuration(0)
    setWantPlay(true)
    setIsPlaying(false)
    setIsScrubbing(false)
    scrubbingRef.current = false
    setZoom(1)
    setPan({ x: 0, y: 0 })
  }, [rightUrl])

  const getActivePaneSize = useCallback(() => {
    const el = stageRef.current
    if (!el) return { w: 800, h: 450 }
    const rect = el.getBoundingClientRect()
    return {
      w: modeRef.current === 'split' ? rect.width / 2 : rect.width,
      h: rect.height
    }
  }, [])

  const applyZoom = useCallback(
    (nextZoomRaw: number, focusClientX?: number, focusClientY?: number) => {
      const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(nextZoomRaw.toFixed(3))))
      if (nextZoom <= 1.001) {
        setZoom(1)
        setPan({ x: 0, y: 0 })
        return
      }
      const el = stageRef.current
      if (!el) {
        setZoom(nextZoom)
        return
      }
      const rect = el.getBoundingClientRect()
      const paneW = modeRef.current === 'split' ? rect.width / 2 : rect.width
      const paneH = rect.height

      if (focusClientX !== undefined && focusClientY !== undefined) {
        let relX = focusClientX - rect.left
        if (modeRef.current === 'split' && relX > paneW) {
          relX -= paneW
        }
        const offsetX = relX - paneW / 2
        const offsetY = focusClientY - rect.top - paneH / 2
        const ratio = nextZoom / Math.max(1, zoomRef.current)
        const rawX = offsetX - (offsetX - panRef.current.x) * ratio
        const rawY = offsetY - (offsetY - panRef.current.y) * ratio
        setZoom(nextZoom)
        setPan(clampPan(rawX, rawY, nextZoom, paneW, paneH))
      } else {
        setZoom(nextZoom)
        setPan((prev) => clampPan(prev.x, prev.y, nextZoom, paneW, paneH))
      }
    },
    []
  )

  const resetView = useCallback(() => {
    setZoom(1)
    setPan({ x: 0, y: 0 })
  }, [])

  // 切换对比模式时按新面板尺寸重新钳制平移边界，并保持视频流畅播放
  useEffect(() => {
    const { w, h } = getActivePaneSize()
    setPan((prev) => clampPan(prev.x, prev.y, zoomRef.current, w, h))
  }, [mode, getActivePaneSize])

  // 非 passive 滚轮事件监听，阻止外层页面滚动并平滑缩放
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18
      applyZoom(zoomRef.current * factor, e.clientX, e.clientY)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [applyZoom])

  // 检测解码失败或 4K/8K 浏览器黑屏（videoWidth === 0），自动降级服务端兼容预览流
  const triggerSideCompatFallback = useCallback(
    (side: 'left' | 'right') => {
      if (side === 'left') {
        const compat = appendCompatParam(leftUrl)
        if (!leftCompatFallback && compat !== leftSrc) {
          setLeftCompatFallback(true)
          setLeftReady(false)
          setLeftErr(false)
          setLeftSrc(compat)
        } else {
          setLeftErr(true)
        }
      } else {
        const compat = appendCompatParam(rightUrl)
        if (!rightCompatFallback && compat !== rightSrc) {
          setRightCompatFallback(true)
          setRightReady(false)
          setRightErr(false)
          setRightSrc(compat)
        } else {
          setRightErr(true)
        }
      }
    },
    [leftUrl, rightUrl, leftCompatFallback, rightCompatFallback, leftSrc, rightSrc]
  )

  const leftSideReady = leftIsVideo ? leftReady : true
  const rightSideReady = rightIsVideo ? rightReady : true
  const bothReady = hasVideo ? leftSideReady && rightSideReady : true
  const anyBuffering = hasVideo
    ? !leftSideReady ||
      !rightSideReady ||
      (leftIsVideo && leftWaiting) ||
      (rightIsVideo && rightWaiting)
    : false

  // 视频双轨/单轨同步：等待视频侧就绪、任一侧缓冲时暂停另一侧、处理未静音自动播放被拒的回退
  useEffect(() => {
    if (!hasVideo) return
    const l = leftIsVideo ? leftVidRef.current : null
    const r = rightIsVideo ? rightVidRef.current : null
    const vids = [l, r].filter((v): v is HTMLVideoElement => Boolean(v))
    if (vids.length === 0) return

    vids.forEach((v) => {
      v.playbackRate = playbackRate
    })

    if (!wantPlay || !bothReady || anyBuffering || isScrubbing) {
      vids.forEach((v) => {
        if (!v.paused) v.pause()
      })
      setIsPlaying(false)
      return
    }

    if (l && r) {
      const targetT = Number.isFinite(l.currentTime) ? l.currentTime : 0
      if (Math.abs(r.currentTime - targetT) > 0.05) {
        try {
          r.currentTime = targetT
        } catch {
          // ignore
        }
      }
    }

    let cancelled = false
    Promise.allSettled(vids.map((v) => v.play())).then((results) => {
      if (cancelled) return
      const anyRejected = results.some((res) => res.status === 'rejected')
      const anyPaused = vids.some((v) => v.paused)
      if (anyRejected && anyPaused) {
        // 若浏览器拦截首次非静音自动播放，重置 wantPlay=false，确保首次按空格立刻起播
        vids.forEach((v) => v.pause())
        setIsPlaying(false)
        setWantPlay(false)
      } else {
        setIsPlaying(vids.every((v) => !v.paused))
      }
    })
    return () => {
      cancelled = true
    }
  }, [hasVideo, leftIsVideo, rightIsVideo, wantPlay, bothReady, anyBuffering, isScrubbing, playbackRate, leftSrc, rightSrc, mode])

  // 高频时间轴同步与防漂移校准
  useEffect(() => {
    if (!hasVideo) return
    let rafId = 0
    const tick = () => {
      const l = leftIsVideo ? leftVidRef.current : null
      const r = rightIsVideo ? rightVidRef.current : null
      const master = l || r
      if (master && !scrubbingRef.current) {
        const mt = master.currentTime || 0
        setCurrentTime(mt)
        const dur = Math.max(
          l && Number.isFinite(l.duration) ? l.duration : 0,
          r && Number.isFinite(r.duration) ? r.duration : 0
        )
        if (dur > 0) setDuration(dur)

        if (l && r && !l.paused && !r.paused) {
          const drift = Math.abs(r.currentTime - mt)
          if (drift > 0.045) {
            try {
              r.currentTime = mt
            } catch {
              // ignore
            }
          }
        }
      }
      rafId = requestAnimationFrame(tick)
    }
    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [hasVideo, leftIsVideo, rightIsVideo])

  const seekBoth = useCallback(
    (timeSec: number) => {
      const l = leftIsVideo ? leftVidRef.current : null
      const r = rightIsVideo ? rightVidRef.current : null
      const maxDur =
        duration ||
        Math.max(
          l && Number.isFinite(l.duration) ? l.duration : 0,
          r && Number.isFinite(r.duration) ? r.duration : 0
        )
      const clamped = Math.max(0, Math.min(maxDur || timeSec, timeSec))
      setCurrentTime(clamped)
      if (l) {
        try {
          l.currentTime = Math.min(clamped, Number.isFinite(l.duration) ? l.duration : clamped)
        } catch {
          // ignore
        }
      }
      if (r) {
        try {
          r.currentTime = Math.min(clamped, Number.isFinite(r.duration) ? r.duration : clamped)
        } catch {
          // ignore
        }
      }
    },
    [duration, leftIsVideo, rightIsVideo]
  )

  const togglePlay = useCallback(() => {
    if (!hasVideo) return
    const l = leftIsVideo ? leftVidRef.current : null
    const r = rightIsVideo ? rightVidRef.current : null
    const vids = [l, r].filter((v): v is HTMLVideoElement => Boolean(v))
    const actuallyPlaying = vids.length > 0 && vids.every((v) => !v.paused)
    if (actuallyPlaying) {
      vids.forEach((v) => v.pause())
      setWantPlay(false)
      setIsPlaying(false)
    } else {
      setWantPlay(true)
      if (vids.length > 0 && bothReady) {
        if (l && r && Math.abs(r.currentTime - l.currentTime) > 0.05) {
          try {
            r.currentTime = l.currentTime
          } catch {
            // ignore
          }
        }
        Promise.allSettled(vids.map((v) => v.play())).then(() => {
          setIsPlaying(vids.every((v) => !v.paused))
        })
      }
    }
  }, [hasVideo, leftIsVideo, rightIsVideo, bothReady])

  const stepFrame = useCallback(
    (deltaFrames: number) => {
      if (!hasVideo) return
      setWantPlay(false)
      const l = leftIsVideo ? leftVidRef.current : null
      const r = rightIsVideo ? rightVidRef.current : null
      if (l && !l.paused) l.pause()
      if (r && !r.paused) r.pause()
      setIsPlaying(false)
      const master = l || r
      const base = master ? master.currentTime : currentTime
      seekBoth(base + deltaFrames * FRAME_STEP_SEC)
    },
    [hasVideo, leftIsVideo, rightIsVideo, currentTime, seekBoth]
  )

  // 全局空格键播放/暂停 & 左右方向键逐帧步进（capture 阶段截获，但避开上层模态框与可交互控件）
  useEffect(() => {
    if (!hasVideo) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (isBlockedByModal(stageRef.current)) return
      if (isInteractiveKeyboardTarget(e.target)) return
      if (e.code === 'Space' || e.key === ' ') {
        if (e.repeat) return
        e.preventDefault()
        e.stopPropagation()
        togglePlay()
        return
      }
      if (e.code === 'ArrowLeft') {
        e.preventDefault()
        e.stopPropagation()
        stepFrame(-1)
        return
      }
      if (e.code === 'ArrowRight') {
        e.preventDefault()
        e.stopPropagation()
        stepFrame(1)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [hasVideo, togglePlay, stepFrame])

  const updateSplitFromClientX = (clientX: number) => {
    const el = stageRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const pct = ((clientX - rect.left) / Math.max(1, rect.width)) * 100
    setSplit(Math.max(2, Math.min(98, pct)))
  }

  const handleDividerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    stageRef.current?.setPointerCapture(e.pointerId)
    dragActionRef.current = { type: 'curtain' }
    updateSplitFromClientX(e.clientX)
  }

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.button !== 1) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)

    const shouldPan = e.button === 1 || zoomRef.current > 1.001 || modeRef.current === 'split'
    if (shouldPan) {
      if (zoomRef.current > 1.001) {
        dragActionRef.current = {
          type: 'pan',
          startX: e.clientX,
          startY: e.clientY,
          origX: panRef.current.x,
          origY: panRef.current.y
        }
        setIsPanning(true)
      }
      return
    }

    dragActionRef.current = { type: 'curtain' }
    updateSplitFromClientX(e.clientX)
  }

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const act = dragActionRef.current
    if (!act) return
    e.preventDefault()
    if (act.type === 'curtain') {
      updateSplitFromClientX(e.clientX)
      return
    }
    const { w, h } = getActivePaneSize()
    const next = clampPan(
      act.origX + (e.clientX - act.startX),
      act.origY + (e.clientY - act.startY),
      zoomRef.current,
      w,
      h
    )
    setPan(next)
  }

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    dragActionRef.current = null
    setIsPanning(false)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
  }

  const handleStageDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (zoomRef.current > 1.001) {
      resetView()
    } else if (!hasVideo) {
      applyZoom(2.5, e.clientX, e.clientY)
    } else {
      togglePlay()
    }
  }

  const mediaTransformStyle: React.CSSProperties = {
    transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
    transformOrigin: 'center center'
  }

  const leftMediaEl =
    leftIsVideo ? (
      <video
        ref={leftVidRef}
        src={leftSrc}
        muted={isMuted}
        playsInline
        preload="auto"
        draggable={false}
        style={mediaTransformStyle}
        onLoadedMetadata={(e) => {
          const el = e.currentTarget
          if (el.videoWidth === 0 || el.videoHeight === 0) {
            triggerSideCompatFallback('left')
            return
          }
          if (Number.isFinite(el.duration) && el.duration > 0) {
            setDuration((prev) => Math.max(prev, el.duration))
          }
        }}
        onCanPlay={() => {
          setLeftReady(true)
          setLeftWaiting(false)
          setLeftErr(false)
        }}
        onWaiting={() => setLeftWaiting(true)}
        onPlaying={() => setLeftWaiting(false)}
        onEnded={() => {
          seekBoth(0)
          if (wantPlay) {
            void leftVidRef.current?.play()
            void rightVidRef.current?.play()
          }
        }}
        onError={() => triggerSideCompatFallback('left')}
        className="pointer-events-none select-none size-full object-contain will-change-transform"
      />
    ) : leftErr ? (
      <div className="flex size-full flex-col items-center justify-center gap-1.5 text-muted-foreground">
        <ImageOff className="size-6 opacity-75" />
        <span className="text-xs font-medium">{leftLabel}加载失败</span>
      </div>
    ) : (
      <img
        src={
          imgRetrySeq > 0 && leftSrc
            ? `${leftSrc}${leftSrc.includes('?') ? '&' : '?'}_r=${imgRetrySeq}`
            : leftSrc
        }
        alt={leftLabel}
        draggable={false}
        style={mediaTransformStyle}
        onLoad={() => setLeftErr(false)}
        onError={() => setLeftErr(true)}
        className="pointer-events-none select-none size-full object-contain will-change-transform"
      />
    )

  const rightMediaEl =
    rightIsVideo ? (
      <video
        ref={rightVidRef}
        src={rightSrc}
        muted={leftIsVideo ? true : isMuted}
        playsInline
        preload="auto"
        draggable={false}
        style={mediaTransformStyle}
        onLoadedMetadata={(e) => {
          const el = e.currentTarget
          if (el.videoWidth === 0 || el.videoHeight === 0) {
            triggerSideCompatFallback('right')
            return
          }
          if (Number.isFinite(el.duration) && el.duration > 0) {
            setDuration((prev) => Math.max(prev, el.duration))
          }
        }}
        onCanPlay={() => {
          setRightReady(true)
          setRightWaiting(false)
          setRightErr(false)
        }}
        onWaiting={() => setRightWaiting(true)}
        onPlaying={() => setRightWaiting(false)}
        onEnded={() => {
          if (!leftIsVideo) {
            seekBoth(0)
            if (wantPlay) {
              void rightVidRef.current?.play()
            }
          }
        }}
        onError={() => triggerSideCompatFallback('right')}
        className="pointer-events-none select-none size-full object-contain will-change-transform"
      />
    ) : rightErr ? (
      <div className="flex size-full flex-col items-center justify-center gap-1.5 text-muted-foreground">
        <ImageOff className="size-6 opacity-75" />
        <span className="text-xs font-medium">{rightLabel}加载失败</span>
      </div>
    ) : (
      <img
        src={
          imgRetrySeq > 0 && rightSrc
            ? `${rightSrc}${rightSrc.includes('?') ? '&' : '?'}_r=${imgRetrySeq}`
            : rightSrc
        }
        alt={rightLabel}
        draggable={false}
        style={mediaTransformStyle}
        onLoad={() => setRightErr(false)}
        onError={() => setRightErr(true)}
        className="pointer-events-none select-none size-full object-contain will-change-transform"
      />
    )

  const stageCursorClass =
    zoom > 1.001
      ? isPanning
        ? 'cursor-grabbing'
        : 'cursor-grab'
      : mode === 'curtain'
        ? 'cursor-ew-resize'
        : 'cursor-default'

  return (
    <div
      draggable={false}
      onDragStart={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      className={`relative flex h-full w-full max-h-full max-w-full flex-col overflow-hidden border border-[var(--studio-border-strong)] bg-[var(--studio-surface)] shadow-xl select-none${
        rounded ? ' rounded-2xl' : ' rounded-xl'
      }`}
    >
      {/* 主画面对比舞台（亮色柔和画布 / 暗色影院底色） */}
      <div
        ref={stageRef}
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerUp}
        onPointerCancel={handleStagePointerUp}
        onDoubleClick={handleStageDoubleClick}
        className={`relative min-h-0 flex-1 overflow-hidden bg-[var(--studio-surface-2)]/85 dark:bg-[#090b0f] touch-none ${stageCursorClass}`}
      >
        {/*
          重要：通过布局样式而非条件卸载切换卷帘/分屏，
          保持 <video> DOM 实例不断裂，切换模式时播放进度与解码缓冲零中断！
        */}
        <div
          className={
            mode === 'split'
              ? 'pointer-events-none absolute inset-y-0 right-0 w-1/2 overflow-hidden'
              : 'pointer-events-none absolute inset-0 overflow-hidden'
          }
        >
          {rightMediaEl}
        </div>

        <div
          className={
            mode === 'split'
              ? 'pointer-events-none absolute inset-y-0 left-0 w-1/2 overflow-hidden'
              : 'pointer-events-none absolute inset-0 overflow-hidden'
          }
          style={mode === 'curtain' ? { clipPath: `inset(0 ${100 - split}% 0 0)` } : undefined}
        >
          {leftMediaEl}
        </div>

        {mode === 'curtain' ? (
          /* 卷帘中线与独立拖拽热区（缩放状态下依然可随时拖动卷帘线） */
          <div
            onPointerDown={handleDividerPointerDown}
            onDoubleClick={(e) => e.stopPropagation()}
            style={{ left: `${split}%` }}
            className="absolute inset-y-0 z-20 -ml-4 flex w-8 cursor-ew-resize items-center justify-center"
            title="左右拖动对比卷帘"
          >
            <div className="h-full w-0.5 bg-white shadow-[0_0_0_1px_rgba(15,23,42,0.22),0_0_12px_rgba(0,0,0,0.45)]" />
            <div className="absolute left-1/2 top-1/2 flex size-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-[var(--studio-border-strong)] bg-[var(--studio-surface)] text-foreground shadow-lg">
              <MoveHorizontal className="size-4" />
            </div>
          </div>
        ) : (
          /* 分屏中央竖向分割线（亮/暗背景均清晰可见） */
          <div className="pointer-events-none absolute inset-y-0 left-1/2 z-10 w-[2px] -translate-x-1/2 bg-[var(--studio-border-strong)] dark:bg-white/40 shadow-[0_0_8px_rgba(0,0,0,0.25)]" />
        )}

        {/* 左右身份角标（亮/暗双主题磨砂卡片） */}
        <span className="pointer-events-none absolute left-3 top-3 z-20 inline-flex items-center gap-1.5 rounded-full border border-[var(--studio-border)] bg-[var(--studio-surface)]/90 px-3 py-1 text-xs font-semibold text-foreground shadow-sm backdrop-blur-md">
          <span className="size-1.5 rounded-full bg-muted-foreground/70" />
          {leftLabel}
        </span>
        <span className="pointer-events-none absolute right-3 top-3 z-20 inline-flex items-center gap-1.5 rounded-full border border-[var(--studio-border)] bg-[var(--studio-surface)]/90 px-3 py-1 text-xs font-semibold text-foreground shadow-sm backdrop-blur-md">
          <span className="size-1.5 rounded-full bg-[var(--studio-accent)]" />
          {rightLabel}
        </span>

        {/* 顶部悬浮工具胶囊：卷帘/分屏切换 + 缩放倍率 */}
        <div
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          className="absolute left-1/2 top-3 z-30 flex -translate-x-1/2 items-center gap-1 rounded-full border border-[var(--studio-border-strong)] bg-[var(--studio-surface)]/92 px-1.5 py-1 text-xs text-foreground shadow-lg backdrop-blur-md"
        >
          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur()
              setMode('curtain')
            }}
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-medium transition cursor-pointer ${
              mode === 'curtain'
                ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)] shadow-xs'
                : 'text-muted-foreground hover:bg-[var(--studio-surface-2)] hover:text-foreground'
            }`}
          >
            <SlidersHorizontal className="size-3.5" />
            卷帘
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur()
              setMode('split')
            }}
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-medium transition cursor-pointer ${
              mode === 'split'
                ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)] shadow-xs'
                : 'text-muted-foreground hover:bg-[var(--studio-surface-2)] hover:text-foreground'
            }`}
          >
            <Columns2 className="size-3.5" />
            分屏
          </button>

          <span className="mx-1 h-3.5 w-px bg-[var(--studio-border-strong)]" />

          <button
            type="button"
            title="缩小"
            onClick={(e) => {
              e.currentTarget.blur()
              applyZoom(zoom / 1.35)
            }}
            disabled={zoom <= MIN_ZOOM + 0.01}
            className="flex size-6 items-center justify-center rounded-full text-muted-foreground transition hover:bg-[var(--studio-surface-2)] hover:text-foreground disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
          >
            <ZoomOut className="size-3.5" />
          </button>
          <button
            type="button"
            title="点击重置 100%"
            onClick={(e) => {
              e.currentTarget.blur()
              resetView()
            }}
            className="min-w-[44px] rounded-full px-1.5 py-0.5 text-center font-mono text-[11.5px] font-medium tabular-nums text-foreground transition hover:bg-[var(--studio-surface-2)] cursor-pointer"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            title="放大"
            onClick={(e) => {
              e.currentTarget.blur()
              applyZoom(zoom * 1.35)
            }}
            disabled={zoom >= MAX_ZOOM - 0.01}
            className="flex size-6 items-center justify-center rounded-full text-muted-foreground transition hover:bg-[var(--studio-surface-2)] hover:text-foreground disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
          >
            <ZoomIn className="size-3.5" />
          </button>
          {zoom > 1.01 && (
            <button
              type="button"
              title="重置视角"
              onClick={(e) => {
                e.currentTarget.blur()
                resetView()
              }}
              className="flex size-6 items-center justify-center rounded-full text-muted-foreground transition hover:bg-[var(--studio-surface-2)] hover:text-foreground cursor-pointer"
            >
              <RotateCcw className="size-3.5" />
            </button>
          )}
        </div>

        {/* 图片对比任一侧加载失败时的一键重试胶囊 */}
        {((!leftIsVideo && leftErr) || (!rightIsVideo && rightErr)) && (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="absolute inset-x-0 bottom-4 z-30 flex justify-center"
          >
            <button
              type="button"
              onClick={() => {
                setLeftErr(false)
                setRightErr(false)
                setImgRetrySeq((n) => n + 1)
              }}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--studio-border-strong)] bg-[var(--studio-surface)]/95 px-3.5 py-1.5 text-xs font-medium text-foreground shadow-lg backdrop-blur-md transition hover:border-[var(--studio-accent)] hover:text-[var(--studio-accent)] cursor-pointer"
            >
              <RefreshCw className="size-3.5" />
              重新加载图片
            </button>
          </div>
        )}

        {/* 双轨加载 / 4K 兼容预览转码缓冲提示 */}
        {hasVideo && (anyBuffering || (leftIsVideo && leftErr) || (rightIsVideo && rightErr)) && (
          <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center">
            <div className="inline-flex items-center gap-2 rounded-full border border-[var(--studio-border-strong)] bg-[var(--studio-surface)]/92 px-3.5 py-1.5 text-xs font-medium text-foreground shadow-lg backdrop-blur-md">
              {(leftIsVideo && leftErr) || (rightIsVideo && rightErr) ? (
                <span className="text-amber-600 dark:text-amber-300">
                  视频流解码受限，请直接下载查看原始高清文件
                </span>
              ) : (
                <>
                  <Loader2 className="size-3.5 animate-spin text-[var(--studio-accent)]" />
                  <span>
                    {leftCompatFallback || rightCompatFallback
                      ? '正在准备高分辨率兼容预览流…'
                      : leftIsVideo && rightIsVideo
                        ? '正在同步缓冲两侧视频…'
                        : '正在加载视频…'}
                  </span>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 底部统一同步时间轴控制条（含视频时显示） */}
      {hasVideo && (
        <VideoTransportBar
          isPlaying={isPlaying || (wantPlay && !bothReady)}
          currentTime={currentTime}
          duration={duration}
          playbackRate={playbackRate}
          isMuted={isMuted}
          onTogglePlay={togglePlay}
          onStepFrame={stepFrame}
          onSeek={seekBoth}
          onScrubStart={() => {
            scrubbingRef.current = true
            setIsScrubbing(true)
          }}
          onScrubEnd={() => {
            scrubbingRef.current = false
            setIsScrubbing(false)
          }}
          onToggleRate={() => setPlaybackRate((r) => (r === 1 ? 0.5 : 1))}
          onToggleMute={() => setIsMuted((m) => !m)}
        />
      )}
    </div>
  )
}
