import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ImageOff, Loader2, Maximize2, RefreshCw, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react'
import { VideoTransportBar } from './VideoTransportBar'

export interface MediaZoomViewerProps {
  kind: 'image' | 'video'
  src: string
  alt?: string
  muted?: boolean
  rounded?: boolean
  /** 仅单图可用：点击「全屏」按钮打开灯箱 */
  onOpenLightbox?: () => void
  /** 可选角落提示（例如兼容预览提示） */
  compatHint?: string | null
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
  w: number,
  h: number
): { x: number; y: number } {
  if (zoom <= 1.001) return { x: 0, y: 0 }
  const maxX = Math.max(0, ((zoom - 1) * w) / 2)
  const maxY = Math.max(0, ((zoom - 1) * h) / 2)
  return {
    x: Math.max(-maxX, Math.min(maxX, panX)),
    y: Math.max(-maxY, Math.min(maxY, panY))
  }
}

/**
 * 增强型单画面审片舞台（亮/暗双主题自适应）：
 * 支持图片与视频滚轮缩放、拖拽平移观察、空格播放/暂停、逐帧步进与 4K/8K 自动兼容预览降级。
 */
export const MediaZoomViewer: React.FC<MediaZoomViewerProps> = ({
  kind,
  src,
  alt = '',
  muted = false,
  rounded = false,
  onOpenLightbox,
  compatHint
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null)
  const vidRef = useRef<HTMLVideoElement | null>(null)

  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const [isPanning, setIsPanning] = useState(false)

  const [activeSrc, setActiveSrc] = useState(src)
  const [compatFallback, setCompatFallback] = useState(false)
  const [buffering, setBuffering] = useState(kind === 'video')
  const [loadError, setLoadError] = useState(false)
  const [retrySeq, setRetrySeq] = useState(0)
  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [isMuted, setIsMuted] = useState(muted)
  const [playbackRate, setPlaybackRate] = useState<0.5 | 1>(1)
  const scrubbingRef = useRef(false)

  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  const panRef = useRef(pan)
  panRef.current = pan
  const panDragRef = useRef<null | {
    startX: number
    startY: number
    origX: number
    origY: number
  }>(null)

  useEffect(() => {
    setActiveSrc(src)
    setCompatFallback(false)
    setBuffering(kind === 'video')
    setLoadError(false)
    setRetrySeq(0)
    setZoom(1)
    setPan({ x: 0, y: 0 })
    setCurrentTime(0)
    setDuration(0)
  }, [src, kind])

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
      if (focusClientX !== undefined && focusClientY !== undefined) {
        const offsetX = focusClientX - rect.left - rect.width / 2
        const offsetY = focusClientY - rect.top - rect.height / 2
        const ratio = nextZoom / Math.max(1, zoomRef.current)
        const rawX = offsetX - (offsetX - panRef.current.x) * ratio
        const rawY = offsetY - (offsetY - panRef.current.y) * ratio
        setZoom(nextZoom)
        setPan(clampPan(rawX, rawY, nextZoom, rect.width, rect.height))
      } else {
        setZoom(nextZoom)
        setPan((prev) => clampPan(prev.x, prev.y, nextZoom, rect.width, rect.height))
      }
    },
    []
  )

  const resetView = useCallback(() => {
    setZoom(1)
    setPan({ x: 0, y: 0 })
  }, [])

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

  const triggerCompatFallback = useCallback(() => {
    const compat = appendCompatParam(src)
    if (!compatFallback && compat !== activeSrc) {
      setCompatFallback(true)
      setBuffering(true)
      setLoadError(false)
      setActiveSrc(compat)
    } else {
      setBuffering(false)
      setLoadError(true)
    }
  }, [src, compatFallback, activeSrc])

  useEffect(() => {
    if (kind !== 'video') return
    const v = vidRef.current
    if (v) v.playbackRate = playbackRate
  }, [kind, playbackRate])

  useEffect(() => {
    if (kind !== 'video') return
    let rafId = 0
    const tick = () => {
      const v = vidRef.current
      if (v && !scrubbingRef.current) {
        setCurrentTime(v.currentTime || 0)
        if (Number.isFinite(v.duration) && v.duration > 0) setDuration(v.duration)
        setIsPlaying(!v.paused && !v.ended)
      }
      rafId = requestAnimationFrame(tick)
    }
    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [kind])

  const togglePlay = useCallback(() => {
    const v = vidRef.current
    if (!v) return
    if (v.paused) {
      void v.play().catch(() => {})
    } else {
      v.pause()
    }
  }, [])

  const seekTo = useCallback(
    (t: number) => {
      const v = vidRef.current
      if (!v) return
      const maxDur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : duration
      const clamped = Math.max(0, Math.min(maxDur || t, t))
      setCurrentTime(clamped)
      try {
        v.currentTime = clamped
      } catch {
        // ignore
      }
    },
    [duration]
  )

  const stepFrame = useCallback(
    (delta: number) => {
      const v = vidRef.current
      if (!v) return
      v.pause()
      seekTo((v.currentTime || 0) + delta * FRAME_STEP_SEC)
    },
    [seekTo]
  )

  // 全局空格键播放/暂停 & 左右方向键逐帧步进（避开上层模态框与可交互控件）
  useEffect(() => {
    if (kind !== 'video') return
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
  }, [kind, togglePlay, stepFrame])

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.button !== 1) return
    if (zoomRef.current <= 1.001) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    panDragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: panRef.current.x,
      origY: panRef.current.y
    }
    setIsPanning(true)
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = panDragRef.current
    if (!d) return
    e.preventDefault()
    const el = stageRef.current
    const rect = el?.getBoundingClientRect()
    const w = rect?.width || 800
    const h = rect?.height || 450
    setPan(
      clampPan(d.origX + (e.clientX - d.startX), d.origY + (e.clientY - d.startY), zoomRef.current, w, h)
    )
  }

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    panDragRef.current = null
    setIsPanning(false)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
  }

  const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (zoomRef.current > 1.001) {
      resetView()
    } else if (kind === 'image') {
      applyZoom(2.5, e.clientX, e.clientY)
    } else {
      togglePlay()
    }
  }

  const transformStyle: React.CSSProperties = {
    transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
    transformOrigin: 'center center'
  }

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
      <div
        ref={stageRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={handleDoubleClick}
        className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[var(--studio-surface-2)]/85 dark:bg-[#090b0f] touch-none ${
          zoom > 1.001 ? (isPanning ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-default'
        }`}
      >
        {kind === 'video' ? (
          <video
            key={activeSrc}
            ref={vidRef}
            src={activeSrc}
            autoPlay
            loop
            muted={isMuted}
            playsInline
            preload="auto"
            draggable={false}
            style={transformStyle}
            onLoadedMetadata={(e) => {
              const el = e.currentTarget
              if (el.videoWidth === 0 || el.videoHeight === 0) {
                triggerCompatFallback()
                return
              }
              if (Number.isFinite(el.duration) && el.duration > 0) {
                setDuration(el.duration)
              }
            }}
            onCanPlay={() => {
              setBuffering(false)
              setLoadError(false)
            }}
            onWaiting={() => setBuffering(true)}
            onPlaying={() => setBuffering(false)}
            onError={triggerCompatFallback}
            className="pointer-events-none select-none size-full object-contain will-change-transform"
          />
        ) : loadError ? (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="flex flex-col items-center justify-center gap-2.5 p-6 text-center text-muted-foreground"
          >
            <div className="flex size-12 items-center justify-center rounded-2xl bg-[var(--studio-surface)] border border-[var(--studio-border)]">
              <ImageOff className="size-6 opacity-80" />
            </div>
            <div className="text-sm font-medium text-foreground">图片加载失败</div>
            <div className="text-xs text-muted-foreground">文件可能已移动或网络中断</div>
            {src && (
              <button
                type="button"
                onClick={() => {
                  setLoadError(false)
                  setRetrySeq((n) => n + 1)
                }}
                className="mt-1 inline-flex items-center gap-1.5 rounded-full border border-[var(--studio-border-strong)] bg-[var(--studio-surface)] px-3.5 py-1 text-xs font-medium text-foreground shadow-xs transition hover:border-[var(--studio-accent)] hover:text-[var(--studio-accent)] cursor-pointer"
              >
                <RefreshCw className="size-3.5" />
                重新加载
              </button>
            )}
          </div>
        ) : (
          <img
            src={
              retrySeq > 0 && activeSrc
                ? `${activeSrc}${activeSrc.includes('?') ? '&' : '?'}_r=${retrySeq}`
                : activeSrc
            }
            alt={alt}
            draggable={false}
            style={transformStyle}
            onLoad={() => setLoadError(false)}
            onError={() => setLoadError(true)}
            className="pointer-events-none select-none size-full object-contain will-change-transform"
          />
        )}

        {/* 顶部悬浮缩放控制胶囊（亮/暗自适应） */}
        <div
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          className="absolute left-1/2 top-3 z-20 flex -translate-x-1/2 items-center gap-1 rounded-full border border-[var(--studio-border-strong)] bg-[var(--studio-surface)]/92 px-1.5 py-1 text-xs text-foreground shadow-lg backdrop-blur-md"
        >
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
          {onOpenLightbox && (
            <>
              <span className="mx-0.5 h-3.5 w-px bg-[var(--studio-border-strong)]" />
              <button
                type="button"
                title="全屏大图"
                onClick={(e) => {
                  e.currentTarget.blur()
                  onOpenLightbox()
                }}
                className="flex size-6 items-center justify-center rounded-full text-muted-foreground transition hover:bg-[var(--studio-surface-2)] hover:text-foreground cursor-pointer"
              >
                <Maximize2 className="size-3.5" />
              </button>
            </>
          )}
        </div>

        {(compatHint || compatFallback) && kind === 'video' && (
          <span className="pointer-events-none absolute right-3 top-3 z-20 rounded-full border border-[var(--studio-border)] bg-[var(--studio-surface)]/90 px-2.5 py-1 text-[11px] font-medium text-foreground shadow-sm backdrop-blur-md">
            {compatHint || '兼容预览 · 下载为原画'}
          </span>
        )}

        {kind === 'video' && (buffering || loadError) && (
          <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center">
            <div className="inline-flex items-center gap-2 rounded-full border border-[var(--studio-border-strong)] bg-[var(--studio-surface)]/92 px-3.5 py-1.5 text-xs font-medium text-foreground shadow-lg backdrop-blur-md">
              {loadError ? (
                <span className="text-amber-600 dark:text-amber-300">
                  视频流解码受限，请点击右上角下载查看原片
                </span>
              ) : (
                <>
                  <Loader2 className="size-3.5 animate-spin text-[var(--studio-accent)]" />
                  <span>{compatFallback ? '正在准备高分辨率兼容预览流…' : '视频缓冲中…'}</span>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {kind === 'video' && (
        <VideoTransportBar
          isPlaying={isPlaying}
          currentTime={currentTime}
          duration={duration}
          playbackRate={playbackRate}
          isMuted={isMuted}
          onTogglePlay={togglePlay}
          onStepFrame={stepFrame}
          onSeek={seekTo}
          onScrubStart={() => {
            scrubbingRef.current = true
          }}
          onScrubEnd={() => {
            scrubbingRef.current = false
          }}
          onToggleRate={() => setPlaybackRate((r) => (r === 1 ? 0.5 : 1))}
          onToggleMute={() => setIsMuted((m) => !m)}
        />
      )}
    </div>
  )
}
