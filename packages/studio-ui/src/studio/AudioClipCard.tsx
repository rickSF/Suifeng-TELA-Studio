import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  IconAdjustmentsHorizontal,
  IconCopy,
  IconFolderOpen,
  IconMusic,
  IconScissors,
  IconTrash,
  IconVolume,
  IconVolumeOff
} from '@tabler/icons-react'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Slider } from '../ui/controls'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '../ui/menus'
import { useAudioWaveformPeaks } from './audioWaveformCache'
import type { SharedAudioClip, SharedAudioTrackRole } from '../types/shared'
import { cn } from '../lib/utils'

export interface AudioClipCardProps {
  clip: SharedAudioClip
  role: SharedAudioTrackRole
  mediaUrl?: string
  leftPx: number
  widthPx: number
  selected: boolean
  dimmed: boolean
  locked: boolean
  canSplitAtPlayhead: boolean
  onSelect: () => void
  onStartMove: (e: React.PointerEvent) => void
  onStartTrim: (e: React.PointerEvent, edge: 'left' | 'right') => void
  onPatch: (patch: Partial<SharedAudioClip>) => void
  onSplitAtPlayhead: () => void
  onDuplicate: () => void
  onDelete: () => void
  onRevealFile?: (relPath: string) => void
}

function formatDb(vol: number): string {
  if (vol <= 0.001) return '-∞ dB'
  const db = 20 * Math.log10(vol)
  if (Math.abs(db) < 0.05) return '0.0 dB'
  return `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`
}

/** 将音量 [0, 2] 映射到波形区 Y 比例 [0.92, 0.08]（1.0 落在视觉舒适中线 0.48） */
function volumeToYRatio(vol: number): number {
  const v = Math.max(0, Math.min(2, vol))
  if (v <= 1) {
    return 0.92 - v * 0.44
  }
  return 0.48 - (v - 1) * 0.4
}

/** 将波形区 Y 比例反算回音量 [0, 2] */
function yRatioToVolume(ratio: number): number {
  const r = Math.max(0.08, Math.min(0.92, ratio))
  if (r >= 0.48) {
    return Math.max(0, (0.92 - r) / 0.44)
  }
  return Math.min(2, 1 + (0.48 - r) / 0.4)
}

/** 平滑缓入/缓出包络函数（近似剪映听感曲线） */
function fadeCurve(t: number): number {
  const c = Math.max(0, Math.min(1, t))
  return Math.pow(c, 0.85)
}

function samplePeakAt(arr: Float32Array | number[], pos: number): number {
  const n = arr.length
  if (n === 0) return 0.25
  if (n === 1) return arr[0] ?? 0.25
  const clamped = Math.max(0, Math.min(n - 1, pos))
  const i0 = Math.floor(clamped)
  const i1 = Math.min(n - 1, i0 + 1)
  const frac = clamped - i0
  const v0 = arr[i0] ?? 0.25
  const v1 = arr[i1] ?? v0
  return v0 + (v1 - v0) * frac
}

const darkModeListeners = new Set<(dark: boolean) => void>()
let darkModeObserver: MutationObserver | null = null

function subscribeDarkMode(cb: (dark: boolean) => void): () => void {
  if (typeof document === 'undefined') return () => {}
  darkModeListeners.add(cb)
  if (!darkModeObserver) {
    const el = document.documentElement
    darkModeObserver = new MutationObserver(() => {
      const next = el.classList.contains('dark')
      darkModeListeners.forEach((fn) => fn(next))
    })
    darkModeObserver.observe(el, { attributes: true, attributeFilter: ['class'] })
  }
  return () => {
    darkModeListeners.delete(cb)
    if (darkModeListeners.size === 0 && darkModeObserver) {
      darkModeObserver.disconnect()
      darkModeObserver = null
    }
  }
}

function useIsDarkMode(): boolean {
  const [dark, setDark] = useState(() =>
    typeof document !== 'undefined' ? document.documentElement.classList.contains('dark') : true
  )
  useEffect(() => subscribeDarkMode(setDark), [])
  return dark
}

const FALLBACK_PEAKS = [
  0.22, 0.48, 0.36, 0.68, 0.52, 0.78, 0.44, 0.62, 0.35, 0.74, 0.58, 0.41,
  0.66, 0.82, 0.49, 0.37, 0.59, 0.71, 0.46, 0.32, 0.55, 0.64, 0.38, 0.28
]

export const AudioClipCard: React.FC<AudioClipCardProps> = React.memo(({
  clip,
  mediaUrl,
  leftPx,
  widthPx,
  selected,
  dimmed,
  locked,
  canSplitAtPlayhead,
  onSelect,
  onStartMove,
  onStartTrim,
  onPatch,
  onSplitAtPlayhead,
  onDuplicate,
  onDelete,
  onRevealFile
}) => {
  const [inspectorOpen, setInspectorOpen] = useState(false)
  const [dragState, setDragState] = useState<
    | null
    | { kind: 'volume'; value: number; xPct: number }
    | { kind: 'fadeIn'; value: number; xPx: number }
    | { kind: 'fadeOut'; value: number; xPx: number }
  >(null)

  const waveBoxRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const dragCleanupRef = useRef<(() => void) | null>(null)
  const [waveSize, setWaveSize] = useState<{ w: number; h: number }>({
    w: Math.max(18, Math.round(widthPx)),
    h: 34
  })

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.()
      dragCleanupRef.current = null
    }
  }, [])

  const isDark = useIsDarkMode()
  const rawPeaks = useAudioWaveformPeaks(mediaUrl, clip.peaks?.length ? clip.peaks : undefined)
  const peaksSource = useMemo<Float32Array | number[]>(() => {
    if (rawPeaks && rawPeaks.length > 0) return rawPeaks
    return FALLBACK_PEAKS
  }, [rawPeaks])

  const effectiveDuration = Math.max(0.1, clip.durationSec)
  const effectiveVolume =
    dragState?.kind === 'volume' ? dragState.value : Math.max(0, Math.min(2, clip.volume ?? 1))
  const effectiveFadeIn =
    dragState?.kind === 'fadeIn'
      ? dragState.value
      : Math.max(0, Math.min(effectiveDuration, clip.fadeInSec || 0))
  const effectiveFadeOut =
    dragState?.kind === 'fadeOut'
      ? dragState.value
      : Math.max(0, Math.min(effectiveDuration - effectiveFadeIn, clip.fadeOutSec || 0))

  const isMuted = clip.muted || dimmed || effectiveVolume <= 0.001
  const cardWidth = Math.max(18, widthPx)

  // 监测波形区实际像素宽高（保证 DPR 锐利渲染、绝不拉伸锯齿）
  useLayoutEffect(() => {
    const el = waveBoxRef.current
    if (!el) return
    const sync = () => {
      const w = Math.max(16, Math.round(el.clientWidth))
      const h = Math.max(20, Math.round(el.clientHeight))
      setWaveSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }))
    }
    sync()
    const obs = new ResizeObserver(sync)
    obs.observe(el)
    return () => obs.disconnect()
  }, [cardWidth])

  // 剪映风格高分 Canvas 声波绘制（细齿等距圆角柱 + 镜像微倒影 + 音量/缓入缓出实时包络联动）
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const w = waveSize.w
    const h = waveSize.h
    if (w < 4 || h < 8) return

    const dpr = Math.min(2.5, window.devicePixelRatio || 1)
    const targetW = Math.round(w * dpr)
    const targetH = Math.round(h * dpr)
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW
      canvas.height = targetH
    }

    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)

    const srcDur = Math.max(0.1, clip.sourceDurationSec || effectiveDuration)
    const trimStart = Math.max(0, clip.trimStartSec || 0)
    const startRatio = Math.max(0, Math.min(0.995, trimStart / srcDur))
    const endRatio = Math.max(
      startRatio + 0.005,
      Math.min(1, (trimStart + effectiveDuration) / srcDur)
    )

    const barW = 2
    const gap = 1
    const pitch = barW + gap
    const barCount = Math.max(4, Math.floor((w - 2) / pitch))
    const baselineY = Math.round(h * 0.78)
    const maxUpH = Math.max(6, baselineY - 3)
    const maxDownH = Math.max(2, h - baselineY - 2)

    // 淡细基线
    ctx.fillStyle = isDark ? 'rgba(94, 234, 212, 0.18)' : 'rgba(13, 148, 136, 0.18)'
    ctx.fillRect(0, baselineY, w, 1)

    // 主声波渐变（剪映青绿发光质感）
    const upGrad = ctx.createLinearGradient(0, 2, 0, baselineY)
    if (isDark) {
      upGrad.addColorStop(0, 'rgba(153, 246, 228, 0.96)')
      upGrad.addColorStop(0.55, 'rgba(45, 212, 191, 0.92)')
      upGrad.addColorStop(1, 'rgba(20, 184, 166, 0.72)')
    } else {
      upGrad.addColorStop(0, 'rgba(13, 148, 136, 0.95)')
      upGrad.addColorStop(0.6, 'rgba(15, 118, 110, 0.85)')
      upGrad.addColorStop(1, 'rgba(17, 94, 89, 0.65)')
    }

    const downGrad = ctx.createLinearGradient(0, baselineY, 0, h)
    if (isDark) {
      downGrad.addColorStop(0, 'rgba(45, 212, 191, 0.36)')
      downGrad.addColorStop(1, 'rgba(20, 184, 166, 0.06)')
    } else {
      downGrad.addColorStop(0, 'rgba(13, 148, 136, 0.3)')
      downGrad.addColorStop(1, 'rgba(13, 148, 136, 0.05)')
    }

    const overGrad = ctx.createLinearGradient(0, 1, 0, baselineY * 0.45)
    overGrad.addColorStop(0, 'rgba(251, 191, 36, 0.95)')
    overGrad.addColorStop(1, 'rgba(45, 212, 191, 0.92)')

    const peakLen = peaksSource.length
    const volVisualScale = clip.muted
      ? 0.14
      : effectiveVolume <= 0.001
        ? 0.04
        : Math.min(1.45, Math.pow(effectiveVolume, 0.82))

    for (let i = 0; i < barCount; i++) {
      const tNorm = barCount > 1 ? i / (barCount - 1) : 0.5
      const localSec = tNorm * effectiveDuration

      // 缓入 / 缓出包络实时衰减声波高度
      let env = 1
      if (effectiveFadeIn > 0.01 && localSec < effectiveFadeIn) {
        env *= fadeCurve(localSec / effectiveFadeIn)
      }
      const remain = effectiveDuration - localSec
      if (effectiveFadeOut > 0.01 && remain < effectiveFadeOut) {
        env *= fadeCurve(remain / effectiveFadeOut)
      }

      // 在当前像素对应的源音频窗口内取局部最大峰值，防止缩放丢失瞬态节拍
      const windowSpan = (endRatio - startRatio) / barCount
      const u0 = startRatio + i * windowSpan
      const u1 = u0 + windowSpan
      const idx0 = u0 * (peakLen - 1)
      const idx1 = u1 * (peakLen - 1)
      let amp = samplePeakAt(peaksSource, (idx0 + idx1) * 0.5)
      if (idx1 - idx0 >= 1) {
        const s0 = Math.max(0, Math.floor(idx0))
        const s1 = Math.min(peakLen - 1, Math.ceil(idx1))
        let localMax = amp
        for (let k = s0; k <= s1; k++) {
          const val = peaksSource[k] ?? 0
          if (val > localMax) localMax = val
        }
        amp = localMax * 0.75 + amp * 0.25
      }

      const scaled = amp * volVisualScale * env
      const upH = Math.max(1.5, Math.min(maxUpH, scaled * maxUpH * 0.92))
      const downH = Math.max(1, Math.min(maxDownH, scaled * maxDownH * 0.82))
      const x = 1 + i * pitch

      // 上半主波柱
      ctx.fillStyle = !clip.muted && effectiveVolume > 1.25 && upH > maxUpH * 0.84 ? overGrad : upGrad
      ctx.beginPath()
      ctx.roundRect(x, baselineY - upH, barW, upH, [1, 1, 0, 0])
      ctx.fill()

      // 下半柔光镜像倒影
      ctx.fillStyle = downGrad
      ctx.beginPath()
      ctx.roundRect(x, baselineY + 1, barW, downH, [0, 0, 1, 1])
      ctx.fill()
    }
  }, [
    waveSize.w,
    waveSize.h,
    peaksSource,
    clip.sourceDurationSec,
    clip.trimStartSec,
    clip.muted,
    effectiveDuration,
    effectiveVolume,
    effectiveFadeIn,
    effectiveFadeOut,
    isDark
  ])

  const fadeInPx = Math.min(waveSize.w, (effectiveFadeIn / effectiveDuration) * waveSize.w)
  const fadeOutPx = Math.min(
    Math.max(0, waveSize.w - fadeInPx),
    (effectiveFadeOut / effectiveDuration) * waveSize.w
  )
  const volYRatio = volumeToYRatio(effectiveVolume)
  const volYPx = volYRatio * waveSize.h

  const startDragVolume = (e: React.PointerEvent) => {
    if (e.button !== 0 || locked) return
    e.stopPropagation()
    e.preventDefault()
    onSelect()

    const box = waveBoxRef.current?.getBoundingClientRect()
    if (!box || box.height <= 4) return
    const xPct = Math.max(12, Math.min(88, ((e.clientX - box.left) / Math.max(1, box.width)) * 100))

    const calcVol = (clientY: number) => {
      const ratio = (clientY - box.top) / box.height
      let v = yRatioToVolume(ratio)
      // 在 100% (0 dB) 附近提供轻微磁吸手感
      if (Math.abs(v - 1.0) < 0.04) v = 1.0
      return Number(Math.max(0, Math.min(2, v)).toFixed(2))
    }

    const firstVal = calcVol(e.clientY)
    setDragState({ kind: 'volume', value: firstVal, xPct })
    onPatch({ volume: firstVal, ...(firstVal > 0.01 && clip.muted ? { muted: false } : {}) })

    const onMove = (ev: PointerEvent) => {
      const next = calcVol(ev.clientY)
      setDragState({ kind: 'volume', value: next, xPct })
      onPatch({ volume: next, ...(next > 0.01 && clip.muted ? { muted: false } : {}) })
    }
    const onUp = () => {
      setDragState(null)
      cleanup()
    }
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null
    }
    dragCleanupRef.current?.()
    dragCleanupRef.current = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  const startDragFade = (e: React.PointerEvent, side: 'fadeIn' | 'fadeOut') => {
    if (e.button !== 0 || locked) return
    e.stopPropagation()
    e.preventDefault()
    onSelect()

    const box = waveBoxRef.current?.getBoundingClientRect()
    if (!box || box.width <= 8) return
    const otherFade = side === 'fadeIn' ? clip.fadeOutSec || 0 : clip.fadeInSec || 0
    const maxFade = Math.max(0, Number((effectiveDuration - otherFade).toFixed(2)))

    const calcFade = (clientX: number) => {
      const rawPx = side === 'fadeIn' ? clientX - box.left : box.right - clientX
      const ratio = Math.max(0, Math.min(1, rawPx / box.width))
      const sec = Math.min(maxFade, ratio * effectiveDuration)
      const snapped = sec < 0.04 ? 0 : Math.round(sec * 20) / 20
      return Number(Math.max(0, Math.min(maxFade, snapped)).toFixed(2))
    }

    const update = (clientX: number) => {
      const val = calcFade(clientX)
      const xPx =
        side === 'fadeIn'
          ? (val / effectiveDuration) * box.width
          : box.width - (val / effectiveDuration) * box.width
      setDragState({ kind: side, value: val, xPx })
      onPatch(side === 'fadeIn' ? { fadeInSec: val } : { fadeOutSec: val })
    }

    update(e.clientX)

    const onMove = (ev: PointerEvent) => update(ev.clientX)
    const onUp = () => {
      setDragState(null)
      cleanup()
    }
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null
    }
    dragCleanupRef.current?.()
    dragCleanupRef.current = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  const maxFadeInSlider = Math.max(0, Number((effectiveDuration - effectiveFadeOut).toFixed(2)))
  const maxFadeOutSlider = Math.max(0, Number((effectiveDuration - effectiveFadeIn).toFixed(2)))
  const showInteractiveHandles = !locked && cardWidth >= 46

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          style={{ left: leftPx, width: cardWidth }}
          onPointerDown={(e) => {
            onSelect()
            if (e.button === 0 && !locked) {
              onStartMove(e)
            }
          }}
          onDoubleClick={(e) => {
            e.stopPropagation()
            onSelect()
            setInspectorOpen(true)
          }}
          title={`${clip.name} (${effectiveDuration.toFixed(1)}s · 音量 ${Math.round(effectiveVolume * 100)}% · 缓入 ${effectiveFadeIn.toFixed(1)}s · 缓出 ${effectiveFadeOut.toFixed(1)}s)`}
          className={cn(
            'group absolute top-1 bottom-1 z-10 select-none',
            locked ? 'cursor-not-allowed' : 'cursor-grab active:cursor-grabbing'
          )}
        >
          {/* 实时拖拽数值浮标（独立于内部裁切层，保证不被裁切） */}
          {dragState && (
            <div
              style={{
                left:
                  dragState.kind === 'volume'
                    ? `${dragState.xPct}%`
                    : `${Math.max(12, Math.min(cardWidth - 12, dragState.xPx))}px`
              }}
              className="pointer-events-none absolute -top-7 z-40 -translate-x-1/2 whitespace-nowrap rounded-md border border-teal-400/40 bg-zinc-950/92 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-teal-200 shadow-lg backdrop-blur-md"
            >
              {dragState.kind === 'volume'
                ? dragState.value <= 0.001
                  ? '静音 · 0%'
                  : `音量 ${Math.round(dragState.value * 100)}% (${formatDb(dragState.value)})`
                : dragState.kind === 'fadeIn'
                  ? `缓入 ${dragState.value.toFixed(2)}s`
                  : `缓出 ${dragState.value.toFixed(2)}s`}
            </div>
          )}

          {/* 卡片主容器（剪映青绿音轨质感） */}
          <div
            className={cn(
              'relative flex size-full flex-col overflow-hidden rounded-[8px] border transition-shadow',
              'bg-gradient-to-b from-teal-500/18 via-emerald-500/12 to-teal-600/18 dark:from-[#124844]/92 dark:via-[#0d3533]/92 dark:to-[#092726]/95',
              selected
                ? 'border-teal-500 ring-2 ring-teal-400/55 shadow-sm dark:border-teal-300 dark:ring-teal-400/45'
                : 'border-teal-600/35 hover:border-teal-500/60 dark:border-teal-400/30 dark:hover:border-teal-300/55',
              isMuted && 'opacity-50 saturate-50'
            )}
          >
            {/* 顶部信息栏 */}
            <div className="relative z-10 flex h-[19px] shrink-0 items-center justify-between gap-1 bg-teal-600/10 px-2 text-[10.5px] font-semibold text-teal-950 dark:bg-black/22 dark:text-teal-50">
              <div className="flex min-w-0 items-center gap-1">
                {clip.muted || effectiveVolume <= 0.001 ? (
                  <IconVolumeOff className="size-3 shrink-0 text-rose-500 dark:text-rose-300" />
                ) : (
                  <IconMusic className="size-3 shrink-0 text-teal-700 dark:text-teal-300" />
                )}
                {cardWidth >= 46 && <span className="truncate">{clip.name}</span>}
              </div>

              <div className="flex shrink-0 items-center gap-1 font-mono text-[9.5px] tabular-nums opacity-85">
                {cardWidth >= 130 && effectiveFadeIn > 0.02 && (
                  <span className="rounded bg-teal-500/20 px-1 text-teal-800 dark:text-teal-200">
                    入{effectiveFadeIn.toFixed(1)}s
                  </span>
                )}
                {cardWidth >= 150 && effectiveFadeOut > 0.02 && (
                  <span className="rounded bg-teal-500/20 px-1 text-teal-800 dark:text-teal-200">
                    出{effectiveFadeOut.toFixed(1)}s
                  </span>
                )}
                {cardWidth >= 96 && Math.abs(effectiveVolume - 1) > 0.02 && (
                  <span className="rounded bg-teal-500/20 px-1 text-teal-900 dark:text-teal-100">
                    {Math.round(effectiveVolume * 100)}%
                  </span>
                )}
                {cardWidth >= 82 && <span>{effectiveDuration.toFixed(1)}s</span>}

                {cardWidth >= 50 && (
                  <Popover open={inspectorOpen} onOpenChange={setInspectorOpen}>
                    <PopoverTrigger asChild>
                      <button
                        type="button"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation()
                          onSelect()
                        }}
                        title="精确调节音量与缓入缓出"
                        className={cn(
                          'ml-0.5 flex size-4 items-center justify-center rounded bg-black/10 text-current transition hover:bg-teal-500 hover:text-white dark:bg-white/12 cursor-pointer',
                          selected || inspectorOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                        )}
                      >
                        <IconAdjustmentsHorizontal className="size-3" />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent
                      align="center"
                      side="top"
                      onPointerDown={(e) => e.stopPropagation()}
                      className="flex w-80 flex-col gap-3 p-3.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <Input
                          value={clip.name}
                          onChange={(e) => onPatch({ name: e.target.value })}
                          aria-label="音频片段名称"
                          className="h-7.5 flex-1 text-xs font-semibold"
                        />
                        <Button
                          variant={clip.muted ? 'destructive' : 'secondary'}
                          size="icon-xs"
                          title={clip.muted ? '取消静音' : '静音此片段'}
                          onClick={() => onPatch({ muted: !clip.muted })}
                        >
                          {clip.muted ? <IconVolumeOff /> : <IconVolume />}
                        </Button>
                      </div>

                      {/* 音量调节 */}
                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-muted-foreground">声音大小</span>
                          <span className="font-mono font-semibold tabular-nums text-foreground">
                            {Math.round(effectiveVolume * 100)}% · {formatDb(effectiveVolume)}
                          </span>
                        </div>
                        <Slider
                          min={0}
                          max={2}
                          step={0.01}
                          value={[effectiveVolume]}
                          onValueChange={([v]) =>
                            onPatch({
                              volume: Number(v.toFixed(2)),
                              ...(v > 0.01 && clip.muted ? { muted: false } : {})
                            })
                          }
                        />
                        <div className="grid grid-cols-4 gap-1 pt-0.5">
                          {[
                            { label: '静音', val: 0 },
                            { label: '50%', val: 0.5 },
                            { label: '100%', val: 1.0 },
                            { label: '150%', val: 1.5 }
                          ].map((p) => (
                            <button
                              key={p.label}
                              type="button"
                              onClick={() =>
                                onPatch({
                                  volume: p.val,
                                  muted: p.val === 0
                                })
                              }
                              className={cn(
                                'rounded-md border py-1 text-[11px] font-medium transition cursor-pointer',
                                Math.abs(effectiveVolume - p.val) < 0.02
                                  ? 'border-teal-500 bg-teal-500/15 text-teal-700 dark:text-teal-200'
                                  : 'border-[var(--studio-border)] bg-[var(--studio-surface-2)]/60 text-muted-foreground hover:text-foreground'
                              )}
                            >
                              {p.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* 缓入 / 缓出时长调节 */}
                      <div className="grid grid-cols-2 gap-3 border-t border-[var(--studio-border)] pt-2.5">
                        <div className="flex flex-col gap-1.5">
                          <div className="flex items-center justify-between gap-1">
                            <span className="font-medium text-muted-foreground">缓入 (秒)</span>
                            <Input
                              type="number"
                              min={0}
                              max={maxFadeInSlider}
                              step={0.1}
                              value={Number(effectiveFadeIn.toFixed(2))}
                              onChange={(e) => {
                                const v = Math.max(
                                  0,
                                  Math.min(maxFadeInSlider, Number(e.target.value) || 0)
                                )
                                onPatch({ fadeInSec: Number(v.toFixed(2)) })
                              }}
                              className="h-6 w-14 px-1.5 text-right font-mono text-[11px] tabular-nums"
                            />
                          </div>
                          <Slider
                            min={0}
                            max={Math.max(0.1, maxFadeInSlider)}
                            step={0.05}
                            value={[Math.min(maxFadeInSlider, effectiveFadeIn)]}
                            onValueChange={([v]) =>
                              onPatch({ fadeInSec: Number(Math.min(maxFadeInSlider, v).toFixed(2)) })
                            }
                          />
                        </div>

                        <div className="flex flex-col gap-1.5">
                          <div className="flex items-center justify-between gap-1">
                            <span className="font-medium text-muted-foreground">缓出 (秒)</span>
                            <Input
                              type="number"
                              min={0}
                              max={maxFadeOutSlider}
                              step={0.1}
                              value={Number(effectiveFadeOut.toFixed(2))}
                              onChange={(e) => {
                                const v = Math.max(
                                  0,
                                  Math.min(maxFadeOutSlider, Number(e.target.value) || 0)
                                )
                                onPatch({ fadeOutSec: Number(v.toFixed(2)) })
                              }}
                              className="h-6 w-14 px-1.5 text-right font-mono text-[11px] tabular-nums"
                            />
                          </div>
                          <Slider
                            min={0}
                            max={Math.max(0.1, maxFadeOutSlider)}
                            step={0.05}
                            value={[Math.min(maxFadeOutSlider, effectiveFadeOut)]}
                            onValueChange={([v]) =>
                              onPatch({
                                fadeOutSec: Number(Math.min(maxFadeOutSlider, v).toFixed(2))
                              })
                            }
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2.5 border-t border-[var(--studio-border)] pt-2.5">
                        <label className="flex flex-col gap-1">
                          <span className="text-muted-foreground">起始位置 (秒)</span>
                          <Input
                            type="number"
                            step={0.1}
                            min={0}
                            value={Number(clip.startSec.toFixed(2))}
                            onChange={(e) =>
                              onPatch({ startSec: Math.max(0, Number(e.target.value) || 0) })
                            }
                            className="h-7.5 tabular-nums text-xs"
                          />
                        </label>
                        <label className="flex flex-col gap-1">
                          <span className="text-muted-foreground">片段时长 (秒)</span>
                          <Input
                            type="number"
                            step={0.1}
                            min={0.2}
                            max={Math.max(
                              0.2,
                              (clip.sourceDurationSec || clip.durationSec) -
                                (clip.trimStartSec || 0)
                            )}
                            value={Number(clip.durationSec.toFixed(2))}
                            onChange={(e) => {
                              const maxDur = Math.max(
                                0.2,
                                (clip.sourceDurationSec || clip.durationSec) -
                                  (clip.trimStartSec || 0)
                              )
                              const v = Math.max(
                                0.2,
                                Math.min(maxDur, Number(e.target.value) || clip.durationSec)
                              )
                              const nextDur = Number(v.toFixed(2))
                              const nextFadeIn = Math.min(clip.fadeInSec || 0, nextDur)
                              const nextFadeOut = Math.min(
                                clip.fadeOutSec || 0,
                                Math.max(0, nextDur - nextFadeIn)
                              )
                              onPatch({
                                durationSec: nextDur,
                                ...(Math.abs(nextFadeIn - (clip.fadeInSec || 0)) > 0.005
                                  ? { fadeInSec: Number(nextFadeIn.toFixed(2)) }
                                  : {}),
                                ...(Math.abs(nextFadeOut - (clip.fadeOutSec || 0)) > 0.005
                                  ? { fadeOutSec: Number(nextFadeOut.toFixed(2)) }
                                  : {})
                              })
                            }}
                            className="h-7.5 tabular-nums text-xs"
                          />
                        </label>
                      </div>

                      <div className="flex items-center justify-between gap-2 border-t border-[var(--studio-border)] pt-2">
                        <Button
                          variant="secondary"
                          size="xs"
                          disabled={!canSplitAtPlayhead}
                          onClick={() => {
                            onSplitAtPlayhead()
                            setInspectorOpen(false)
                          }}
                        >
                          <IconScissors className="size-3.5" />
                          在播放头切分
                        </Button>
                        <Button
                          variant="destructive"
                          size="xs"
                          onClick={() => {
                            setInspectorOpen(false)
                            onDelete()
                          }}
                        >
                          <IconTrash className="size-3.5" />
                          删除
                        </Button>
                      </div>
                    </PopoverContent>
                  </Popover>
                )}
              </div>
            </div>

            {/* 波形与直接交互包络区 */}
            <div ref={waveBoxRef} className="relative min-h-0 flex-1 overflow-hidden">
              <canvas
                ref={canvasRef}
                className="pointer-events-none block size-full"
              />

              {/* 缓入 / 缓出柔和曲面阴影与包络曲线 SVG */}
              <svg
                viewBox={`0 0 ${Math.max(1, waveSize.w)} ${Math.max(1, waveSize.h)}`}
                preserveAspectRatio="none"
                className="pointer-events-none absolute inset-0 size-full"
              >
                {/* 0 dB 参考虚线（拖音量时显示） */}
                {dragState?.kind === 'volume' && (
                  <line
                    x1={0}
                    y1={volumeToYRatio(1) * waveSize.h}
                    x2={waveSize.w}
                    y2={volumeToYRatio(1) * waveSize.h}
                    stroke={isDark ? 'rgba(255,255,255,0.28)' : 'rgba(15,23,42,0.25)'}
                    strokeWidth={1}
                    strokeDasharray="3 3"
                  />
                )}

                {/* 缓入包络遮罩与曲线 */}
                {fadeInPx > 1 && (
                  <>
                    <path
                      d={`M 0 0 L ${fadeInPx} 0 L ${fadeInPx} ${volYPx} Q ${fadeInPx * 0.35} ${volYPx} 0 ${waveSize.h} Z`}
                      fill={isDark ? 'rgba(0, 0, 0, 0.38)' : 'rgba(15, 23, 42, 0.16)'}
                    />
                    <path
                      d={`M 0 ${waveSize.h} Q ${fadeInPx * 0.35} ${volYPx} ${fadeInPx} ${volYPx}`}
                      fill="none"
                      stroke={isDark ? 'rgba(204, 251, 241, 0.92)' : 'rgba(13, 148, 136, 0.92)'}
                      strokeWidth={1.6}
                    />
                  </>
                )}

                {/* 缓出包络遮罩与曲线 */}
                {fadeOutPx > 1 && (
                  <>
                    <path
                      d={`M ${waveSize.w} 0 L ${waveSize.w - fadeOutPx} 0 L ${waveSize.w - fadeOutPx} ${volYPx} Q ${waveSize.w - fadeOutPx * 0.35} ${volYPx} ${waveSize.w} ${waveSize.h} Z`}
                      fill={isDark ? 'rgba(0, 0, 0, 0.38)' : 'rgba(15, 23, 42, 0.16)'}
                    />
                    <path
                      d={`M ${waveSize.w - fadeOutPx} ${volYPx} Q ${waveSize.w - fadeOutPx * 0.35} ${volYPx} ${waveSize.w} ${waveSize.h}`}
                      fill="none"
                      stroke={isDark ? 'rgba(204, 251, 241, 0.92)' : 'rgba(13, 148, 136, 0.92)'}
                      strokeWidth={1.6}
                    />
                  </>
                )}

                {/* 水平音量包络连线 */}
                <line
                  x1={fadeInPx}
                  y1={volYPx}
                  x2={Math.max(fadeInPx, waveSize.w - fadeOutPx)}
                  y2={volYPx}
                  stroke={
                    dragState?.kind === 'volume'
                      ? '#5eead4'
                      : isDark
                        ? 'rgba(240, 253, 250, 0.72)'
                        : 'rgba(15, 118, 110, 0.78)'
                  }
                  strokeWidth={dragState?.kind === 'volume' ? 2 : 1.35}
                />
              </svg>

              {/* 可上下拖拽的音量线热区 */}
              {showInteractiveHandles && (
                <div
                  style={{
                    left: Math.max(12, fadeInPx + 6),
                    right: Math.max(12, fadeOutPx + 6),
                    top: Math.max(0, volYPx - 5)
                  }}
                  onPointerDown={startDragVolume}
                  onDoubleClick={(e) => {
                    e.stopPropagation()
                    onPatch({ volume: 1.0, muted: false })
                  }}
                  title={`上下拖动调节音量（当前 ${Math.round(effectiveVolume * 100)}% · ${formatDb(effectiveVolume)}，双击重置 100%）`}
                  className="absolute z-20 h-[10px] cursor-ns-resize"
                />
              )}

              {/* 左上缓入拖拽手柄圆点（略微内缩避开左裁切手柄） */}
              {showInteractiveHandles && (
                <button
                  type="button"
                  style={{
                    left: Math.max(14, Math.min(waveSize.w - 18, fadeInPx)),
                    top: Math.max(4, Math.min(waveSize.h - 8, volYPx))
                  }}
                  onPointerDown={(e) => startDragFade(e, 'fadeIn')}
                  onDoubleClick={(e) => {
                    e.stopPropagation()
                    onPatch({ fadeInSec: 0 })
                  }}
                  title={`左右拖动调节缓入（当前 ${effectiveFadeIn.toFixed(2)}s，双击归零）`}
                  className={cn(
                    'absolute z-25 flex size-3 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-teal-600 bg-white shadow-sm transition hover:scale-125 dark:border-teal-900 cursor-ew-resize',
                    dragState?.kind === 'fadeIn' || selected || effectiveFadeIn > 0.01
                      ? 'opacity-100'
                      : 'opacity-0 group-hover:opacity-100'
                  )}
                />
              )}

              {/* 右上缓出拖拽手柄圆点（略微内缩避开右裁切手柄） */}
              {showInteractiveHandles && (
                <button
                  type="button"
                  style={{
                    left: Math.max(18, Math.min(waveSize.w - 14, waveSize.w - fadeOutPx)),
                    top: Math.max(4, Math.min(waveSize.h - 8, volYPx))
                  }}
                  onPointerDown={(e) => startDragFade(e, 'fadeOut')}
                  onDoubleClick={(e) => {
                    e.stopPropagation()
                    onPatch({ fadeOutSec: 0 })
                  }}
                  title={`左右拖动调节缓出（当前 ${effectiveFadeOut.toFixed(2)}s，双击归零）`}
                  className={cn(
                    'absolute z-25 flex size-3 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-teal-600 bg-white shadow-sm transition hover:scale-125 dark:border-teal-900 cursor-ew-resize',
                    dragState?.kind === 'fadeOut' || selected || effectiveFadeOut > 0.01
                      ? 'opacity-100'
                      : 'opacity-0 group-hover:opacity-100'
                  )}
                />
              )}
            </div>

            {/* 左右边缘裁切手柄（独立外缘热区，与缓入缓出互不冲突） */}
            {!locked && (
              <>
                <div
                  onPointerDown={(e) => {
                    e.stopPropagation()
                    onSelect()
                    onStartTrim(e, 'left')
                  }}
                  title="向内拖动裁剪音频开头，向外可拉回（不超过原音频）"
                  className="absolute inset-y-0 left-0 z-30 flex w-2.5 cursor-ew-resize items-center justify-center hover:bg-teal-400/35"
                >
                  <span className="h-6 w-[2.5px] rounded-full bg-teal-600 opacity-0 transition group-hover:opacity-90 dark:bg-teal-200" />
                </div>
                <div
                  onPointerDown={(e) => {
                    e.stopPropagation()
                    onSelect()
                    onStartTrim(e, 'right')
                  }}
                  title="向内拖动裁剪音频结尾，向外可拉回（不超过原音频）"
                  className="absolute inset-y-0 right-0 z-30 flex w-2.5 cursor-ew-resize items-center justify-center hover:bg-teal-400/35"
                >
                  <span className="h-6 w-[2.5px] rounded-full bg-teal-600 opacity-0 transition group-hover:opacity-90 dark:bg-teal-200" />
                </div>
              </>
            )}
          </div>
        </div>
      </ContextMenuTrigger>

      <ContextMenuContent>
        <ContextMenuLabel>
          {clip.name} · {effectiveDuration.toFixed(1)}s
        </ContextMenuLabel>
        <ContextMenuItem onClick={() => setInspectorOpen(true)}>
          <IconAdjustmentsHorizontal className="text-[var(--studio-accent)]" />
          声音大小与缓入缓出设置
        </ContextMenuItem>
        <ContextMenuItem disabled={!canSplitAtPlayhead} onClick={onSplitAtPlayhead}>
          <IconScissors className="text-[var(--studio-accent)]" />
          在当前播放头切分
        </ContextMenuItem>
        <ContextMenuItem onClick={() => onPatch({ muted: !clip.muted })}>
          {clip.muted ? (
            <IconVolume className="text-emerald-500" />
          ) : (
            <IconVolumeOff className="text-muted-foreground" />
          )}
          {clip.muted ? '取消静音' : '静音此片段'}
        </ContextMenuItem>
        <ContextMenuItem onClick={onDuplicate}>
          <IconCopy className="text-muted-foreground" />
          复制一份到后面
        </ContextMenuItem>
        <ContextMenuSeparator />
        {onRevealFile && (
          <ContextMenuItem onClick={() => onRevealFile(clip.relPath)}>
            <IconFolderOpen className="text-muted-foreground" />
            在文件夹中定位音频
          </ContextMenuItem>
        )}
        <ContextMenuItem variant="destructive" onClick={onDelete}>
          <IconTrash />
          删除此音频片段
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
})

AudioClipCard.displayName = 'AudioClipCard'
