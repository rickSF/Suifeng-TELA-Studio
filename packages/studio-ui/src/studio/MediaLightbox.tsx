import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  IconChevronLeft,
  IconChevronRight,
  IconDownload,
  IconMaximize,
  IconPhotoOff,
  IconPlayerPlayFilled,
  IconRefresh,
  IconX,
  IconZoomIn,
  IconZoomOut
} from '@tabler/icons-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog'
import { Button } from '../ui/button'
import { Badge } from '../ui/badge'
import { StudioImage } from '../ui/StudioImage'
import { cn } from '../lib/utils'
import { useMediaLightbox } from './useMediaLightbox'

export const MediaLightbox: React.FC = () => {
  const lightbox = useMediaLightbox()
  const [scale, setScale] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null)
  const [videoDuration, setVideoDuration] = useState<number | null>(null)
  const [imgFailed, setImgFailed] = useState(false)
  const [imgRetrySeq, setImgRetrySeq] = useState(0)
  const [downloading, setDownloading] = useState(false)

  const stageRef = useRef<HTMLDivElement | null>(null)
  const dragOriginRef = useRef({ startX: 0, startY: 0, originX: 0, originY: 0 })

  const currentItem = lightbox.items[lightbox.currentIndex] || lightbox.items[0] || null
  const hasMultiple = lightbox.items.length > 1
  const zoomPct = Math.round(scale * 100)

  const clampLightboxPan = useCallback((x: number, y: number, nextScale: number) => {
    if (nextScale <= 1.01) return { x: 0, y: 0 }
    const rect = stageRef.current?.getBoundingClientRect()
    const w = rect?.width || window.innerWidth || 1200
    const h = rect?.height || window.innerHeight || 800
    const maxX = Math.max(0, ((nextScale - 1) * w) / 2)
    const maxY = Math.max(0, ((nextScale - 1) * h) / 2)
    return {
      x: Math.max(-maxX, Math.min(maxX, x)),
      y: Math.max(-maxY, Math.min(maxY, y))
    }
  }, [])

  const resetTransform = useCallback(() => {
    setScale(1)
    setPan({ x: 0, y: 0 })
    setDragging(false)
  }, [])

  const zoomBy = useCallback(
    (delta: number) => {
      setScale((prev) => {
        const next = Math.max(0.5, Math.min(4, Number((prev + delta).toFixed(2))))
        setPan((cur) => clampLightboxPan(cur.x, cur.y, next))
        return next
      })
    },
    [clampLightboxPan]
  )

  const stepItem = useCallback(
    (delta: number) => {
      if (!hasMultiple) return
      lightbox.setIndex(lightbox.currentIndex + delta)
    },
    [hasMultiple, lightbox]
  )

  useEffect(() => {
    resetTransform()
    setDims(null)
    setVideoDuration(null)
    setImgFailed(false)
    setImgRetrySeq(0)
  }, [lightbox.isOpen, lightbox.currentIndex, currentItem?.url, resetTransform])

  useEffect(() => {
    if (!lightbox.isOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft' && hasMultiple) {
        e.preventDefault()
        stepItem(-1)
      } else if (e.key === 'ArrowRight' && hasMultiple) {
        e.preventDefault()
        stepItem(1)
      } else if ((e.key === '+' || e.key === '=') && currentItem?.kind === 'image') {
        e.preventDefault()
        zoomBy(0.25)
      } else if (e.key === '-' && currentItem?.kind === 'image') {
        e.preventDefault()
        zoomBy(-0.25)
      } else if (e.key === '0' && currentItem?.kind === 'image') {
        e.preventDefault()
        resetTransform()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [lightbox.isOpen, hasMultiple, currentItem?.kind, stepItem, zoomBy, resetTransform])

  useEffect(() => {
    if (!lightbox.isOpen || currentItem?.kind !== 'image') return
    const el = stageRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      zoomBy(e.deltaY < 0 ? 0.2 : -0.2)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [lightbox.isOpen, currentItem?.kind, zoomBy])

  const metaParts: string[] = []
  if (currentItem?.subtitle) metaParts.push(currentItem.subtitle)
  if (dims) metaParts.push(`${dims.w} × ${dims.h}`)
  if (currentItem?.kind === 'video' && videoDuration && Number.isFinite(videoDuration)) {
    metaParts.push(`${videoDuration.toFixed(1)}s`)
  }
  const metaText = metaParts.join(' · ')

  const handleDownload = async () => {
    if (!currentItem?.url || downloading) return
    const rawName =
      currentItem.downloadName ||
      currentItem.title ||
      (currentItem.kind === 'video' ? 'preview.mp4' : 'preview.png')
    const safeName = rawName.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'download'
    const finalName = /\.[a-z0-9]{2,5}$/i.test(safeName)
      ? safeName
      : `${safeName}${currentItem.kind === 'video' ? '.mp4' : '.png'}`

    setDownloading(true)
    try {
      const resp = await fetch(currentItem.url)
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
      const blob = await resp.blob()
      const blobUrl = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = blobUrl
      a.download = finalName
      a.style.display = 'none'
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(blobUrl), 1500)
    } catch {
      window.open(currentItem.url, '_blank', 'noopener,noreferrer')
    } finally {
      setDownloading(false)
    }
  }

  return (
    <Dialog open={lightbox.isOpen} onOpenChange={(open) => !open && lightbox.close()}>
      <DialogContent
        showClose={false}
        overlayClassName="bg-black/90 backdrop-blur-md"
        className="left-0 top-0 flex h-screen w-screen max-w-none translate-x-0 translate-y-0 flex-col rounded-none border-none bg-transparent p-0 text-white shadow-none"
      >
        <DialogTitle className="sr-only">{currentItem?.title || '全屏素材预览'}</DialogTitle>
        <DialogDescription className="sr-only">
          全屏查看图片或视频素材，支持缩放、拖拽、左右翻页与下载，按 ESC 关闭。
        </DialogDescription>

        {/* Top Floating Toolbar */}
        <div className="pointer-events-none relative z-20 flex shrink-0 items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
          <div className="pointer-events-auto flex min-w-0 items-center gap-2 rounded-full border border-white/15 bg-black/65 px-3.5 py-1.5 backdrop-blur-md">
            {currentItem?.badge && (
              <Badge variant="glass" className="px-2 py-0.5 text-xs">
                {currentItem.badge}
              </Badge>
            )}
            <span className="max-w-[36vw] truncate text-sm font-semibold text-white">
              {currentItem?.title || '素材预览'}
            </span>
            {metaText && (
              <span className="hidden text-xs tabular-nums text-white/65 sm:inline">{metaText}</span>
            )}
            {hasMultiple && (
              <span className="rounded-full bg-white/15 px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-white/90">
                {lightbox.currentIndex + 1} / {lightbox.items.length}
              </span>
            )}
          </div>

          <div className="pointer-events-auto flex items-center gap-2">
            {currentItem?.kind === 'image' && (
              <div className="flex items-center gap-0.5 rounded-full border border-white/15 bg-black/65 p-1 backdrop-blur-md">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-white/85 hover:bg-white/15 hover:text-white"
                  title="缩小 (-)"
                  onClick={() => zoomBy(-0.25)}
                >
                  <IconZoomOut />
                </Button>
                <button
                  type="button"
                  onClick={resetTransform}
                  title="重置缩放 (0)"
                  className="min-w-[50px] rounded-full px-1.5 py-1 text-center font-mono text-xs font-semibold tabular-nums text-white/90 transition hover:bg-white/15 cursor-pointer"
                >
                  {zoomPct}%
                </button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-white/85 hover:bg-white/15 hover:text-white"
                  title="放大 (+)"
                  onClick={() => zoomBy(0.25)}
                >
                  <IconZoomIn />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-white/85 hover:bg-white/15 hover:text-white"
                  title="适配窗口 (0)"
                  onClick={resetTransform}
                >
                  <IconMaximize />
                </Button>
              </div>
            )}

            <Button
              variant="glass"
              size="icon"
              title="下载原文件"
              disabled={downloading}
              onClick={() => void handleDownload()}
            >
              <IconDownload />
            </Button>
            <Button variant="glass" size="icon" title="关闭预览 (ESC)" onClick={() => lightbox.close()}>
              <IconX />
            </Button>
          </div>
        </div>

        {/* Center Media Stage */}
        <div
          ref={stageRef}
          className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden px-4 pb-4 sm:px-14"
          onClick={(e) => {
            if (e.target === e.currentTarget) lightbox.close()
          }}
        >
          {hasMultiple && (
            <Button
              variant="glass"
              size="icon"
              className="absolute left-3 top-1/2 z-20 size-10 -translate-y-1/2 rounded-full sm:left-5"
              title="上一个 (←)"
              onClick={(e) => {
                e.stopPropagation()
                stepItem(-1)
              }}
            >
              <IconChevronLeft />
            </Button>
          )}

          {currentItem?.kind === 'image' && (
            <div
              className={cn(
                'flex max-h-full max-w-full items-center justify-center',
                scale > 1.01 ? (dragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-zoom-in'
              )}
              onDoubleClick={(e) => {
                e.stopPropagation()
                if (scale > 1.05) resetTransform()
                else {
                  setScale(2)
                  setPan({ x: 0, y: 0 })
                }
              }}
              onPointerDown={(e) => {
                e.stopPropagation()
                if (scale <= 1.01 || e.button !== 0) return
                setDragging(true)
                dragOriginRef.current = {
                  startX: e.clientX,
                  startY: e.clientY,
                  originX: pan.x,
                  originY: pan.y
                }
                e.currentTarget.setPointerCapture(e.pointerId)
              }}
              onPointerMove={(e) => {
                if (!dragging) return
                setPan(
                  clampLightboxPan(
                    dragOriginRef.current.originX + (e.clientX - dragOriginRef.current.startX),
                    dragOriginRef.current.originY + (e.clientY - dragOriginRef.current.startY),
                    scale
                  )
                )
              }}
              onPointerUp={(e) => {
                if (!dragging) return
                setDragging(false)
                try {
                  e.currentTarget.releasePointerCapture(e.pointerId)
                } catch {
                  // ignore
                }
              }}
              onPointerCancel={(e) => {
                if (!dragging) return
                setDragging(false)
                try {
                  e.currentTarget.releasePointerCapture(e.pointerId)
                } catch {
                  // ignore
                }
              }}
            >
              {imgFailed ? (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-white/15 bg-black/55 px-8 py-8 text-center text-white/80 backdrop-blur-md"
                >
                  <IconPhotoOff className="size-10 text-white/55" />
                  <div className="text-sm font-medium text-white">图片加载失败</div>
                  <Button
                    variant="glass"
                    size="sm"
                    onClick={() => {
                      setImgFailed(false)
                      setImgRetrySeq((n) => n + 1)
                    }}
                  >
                    <IconRefresh className="size-4" />
                    重新加载
                  </Button>
                </div>
              ) : (
                <img
                  key={`${currentItem.url}_${imgRetrySeq}`}
                  src={
                    imgRetrySeq > 0
                      ? `${currentItem.url}${currentItem.url.includes('?') ? '&' : '?'}_r=${imgRetrySeq}`
                      : currentItem.url
                  }
                  alt={currentItem.title || ''}
                  draggable={false}
                  onLoad={(e) => {
                    setImgFailed(false)
                    const img = e.currentTarget
                    if (img.naturalWidth > 0) setDims({ w: img.naturalWidth, h: img.naturalHeight })
                  }}
                  onError={() => setImgFailed(true)}
                  style={{ transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${scale})` }}
                  className={cn(
                    'max-h-[78vh] max-w-[88vw] select-none rounded-xl object-contain shadow-2xl ring-1 ring-white/12 transition-transform',
                    dragging ? 'duration-0' : 'duration-150'
                  )}
                />
              )}
            </div>
          )}

          {currentItem?.kind === 'video' && (
            <video
              key={currentItem.url}
              src={currentItem.url}
              controls
              autoPlay
              playsInline
              loop
              onClick={(e) => e.stopPropagation()}
              onLoadedMetadata={(e) => {
                const v = e.currentTarget
                if (v.videoWidth > 0) setDims({ w: v.videoWidth, h: v.videoHeight })
                if (Number.isFinite(v.duration) && v.duration > 0) setVideoDuration(v.duration)
              }}
              className="max-h-[78vh] max-w-[88vw] rounded-xl bg-black shadow-2xl ring-1 ring-white/15 outline-none"
            />
          )}

          {hasMultiple && (
            <Button
              variant="glass"
              size="icon"
              className="absolute right-3 top-1/2 z-20 size-10 -translate-y-1/2 rounded-full sm:right-5"
              title="下一个 (→)"
              onClick={(e) => {
                e.stopPropagation()
                stepItem(1)
              }}
            >
              <IconChevronRight />
            </Button>
          )}
        </div>

        {/* Bottom Thumbnail Rail */}
        {hasMultiple && (
          <div
            className="relative z-20 flex shrink-0 items-center justify-center px-4 pb-4"
            onClick={(e) => {
              if (e.target === e.currentTarget) lightbox.close()
            }}
          >
            <div className="flex max-w-[88vw] items-center gap-1.5 overflow-x-auto rounded-2xl border border-white/15 bg-black/65 p-1.5 backdrop-blur-md">
              {lightbox.items.map((item, idx) => (
                <button
                  key={item.id || `${item.url}_${idx}`}
                  type="button"
                  title={item.title || `素材 ${idx + 1}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    lightbox.setIndex(idx)
                  }}
                  className={cn(
                    'relative size-12 shrink-0 overflow-hidden rounded-lg border-2 bg-black/60 transition cursor-pointer',
                    idx === lightbox.currentIndex
                      ? 'border-white opacity-100 shadow-md scale-[1.03]'
                      : 'border-transparent opacity-55 hover:opacity-90'
                  )}
                >
                  {item.kind === 'image' ? (
                    <StudioImage
                      src={item.url}
                      compact
                      alt=""
                      draggable={false}
                      className="size-full object-cover"
                    />
                  ) : (
                    <>
                      <video src={item.url} muted preload="metadata" className="size-full object-cover" />
                      <span className="absolute inset-0 flex items-center justify-center bg-black/35 text-white">
                        <IconPlayerPlayFilled className="size-3.5" />
                      </span>
                    </>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
