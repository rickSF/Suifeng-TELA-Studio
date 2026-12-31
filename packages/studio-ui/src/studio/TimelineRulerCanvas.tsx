import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from 'react'

export interface TimelineRulerHandle {
  redraw: (scrollLeftOverride?: number) => void
}

export interface TimelineRulerCanvasProps {
  viewportWidth: number
  headerOffsetPx: number
  pxPerSec: number
  fps: number
  playheadSec: number
  contentEndSec: number
  /** 是否在标尺 Canvas 内绘制播放头顶标（若外部使用统一 DOM 播放头请传 false，彻底杜绝双层错位） */
  showPlayhead?: boolean
  /** 读取实时 DOM scrollLeft，避免缩容/重置时残留旧偏移 */
  getScrollLeft?: () => number
  /** 可选：滚动容器引用，用于在标尺上拖动至左右边缘时自动平滑滚屏 */
  scrollContainerRef?: React.RefObject<HTMLDivElement | null>
  onScrubStart?: () => void
  onScrubSec: (sec: number) => void
  onScrubEnd?: () => void
  onHoverChange?: (info: { sec: number; viewportX: number } | null) => void
}

interface RulerGridSpec {
  majorSec: number
  midSec: number | null
  minorSec: number
  frameMode: boolean
}

function pickRulerGrid(pxPerSec: number, fps: number): RulerGridSpec {
  const safeFps = Math.max(1, Math.round(fps || 24))
  if (pxPerSec >= 320) {
    return { majorSec: 0.5, midSec: 0.25, minorSec: 1 / safeFps, frameMode: true }
  }
  if (pxPerSec >= 190) {
    return { majorSec: 0.5, midSec: 0.25, minorSec: 0.05, frameMode: false }
  }
  if (pxPerSec >= 105) {
    return { majorSec: 1, midSec: 0.5, minorSec: 0.1, frameMode: false }
  }
  if (pxPerSec >= 56) {
    return { majorSec: 2, midSec: 1, minorSec: 0.2, frameMode: false }
  }
  if (pxPerSec >= 28) {
    return { majorSec: 5, midSec: 1, minorSec: 0.5, frameMode: false }
  }
  if (pxPerSec >= 16) {
    return { majorSec: 10, midSec: 5, minorSec: 1, frameMode: false }
  }
  return { majorSec: 15, midSec: 5, minorSec: 1, frameMode: false }
}

function formatRulerLabel(sec: number, majorSec: number, fps: number): string {
  const s = Math.max(0, sec)
  const mins = Math.floor(s / 60)
  const rem = s - mins * 60
  if (majorSec < 1) {
    const wholeSec = Math.floor(rem + 1e-6)
    const frac = rem - wholeSec
    const frames = Math.round(frac * Math.max(1, fps))
    if (frames === 0) {
      return `${String(mins).padStart(2, '0')}:${String(wholeSec).padStart(2, '0')}`
    }
    return `${String(mins).padStart(2, '0')}:${String(wholeSec).padStart(2, '0')}.${String(frames).padStart(2, '0')}f`
  }
  const wholeSec = Math.round(rem)
  return `${String(mins).padStart(2, '0')}:${String(wholeSec).padStart(2, '0')}`
}

/**
 * 全屏宽度自适应高清 Canvas 时间标尺：
 * 1) 始终覆盖整个时间轴可视宽度；左侧轨道头滚出视野或折叠后自动无缝延展至最左端
 * 2) 随连续缩放实时细化刻度（15s → 10s → 5s → 2s → 1s → 0.5s → 0.1s → 单帧）
 * 3) 支持实时读取真实 scrollLeft 与关闭 Canvas 播放头（交由外部统一 DOM 播放头保证 0 错位）
 */
export const TimelineRulerCanvas = forwardRef<TimelineRulerHandle, TimelineRulerCanvasProps>(
  (
    {
      viewportWidth,
      headerOffsetPx,
      pxPerSec,
      fps,
      playheadSec,
      contentEndSec,
      showPlayhead = true,
      getScrollLeft,
      scrollContainerRef,
      onScrubStart,
      onScrubSec,
      onScrubEnd,
      onHoverChange
    },
    ref
  ) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null)
    const latestScrollRef = useRef(0)
    const scrubbingRef = useRef(false)
    const latestClientXRef = useRef(0)
    const edgeRafRef = useRef(0)
    const getScrollLeftRef = useRef(getScrollLeft)
    getScrollLeftRef.current = getScrollLeft

    const readLiveScroll = useCallback((override?: number) => {
      if (override !== undefined) {
        latestScrollRef.current = override
        return override
      }
      if (getScrollLeftRef.current) {
        const live = getScrollLeftRef.current()
        latestScrollRef.current = live
        return live
      }
      return latestScrollRef.current
    }, [])

    const draw = useCallback(
      (overrideScroll?: number) => {
        const canvas = canvasRef.current
        if (!canvas) return
        const w = Math.max(1, Math.floor(viewportWidth))
        const h = 30
        const dpr = Math.min(window.devicePixelRatio || 1, 2)

        const targetW = Math.round(w * dpr)
        const targetH = Math.round(h * dpr)
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW
          canvas.height = targetH
        }

        const ctx = canvas.getContext('2d')
        if (!ctx) return

        const sl = readLiveScroll(overrideScroll)
        const clipLeft = Math.max(0, headerOffsetPx - sl)

        ctx.save()
        ctx.scale(dpr, dpr)
        ctx.clearRect(0, 0, w, h)

        if (clipLeft >= w) {
          ctx.restore()
          return
        }

        ctx.beginPath()
        ctx.rect(clipLeft, 0, w - clipLeft, h)
        ctx.clip()

        const styles = getComputedStyle(document.documentElement)
        const isDark = document.documentElement.classList.contains('dark')
        const accent = styles.getPropertyValue('--studio-accent').trim() || '#2563eb'
        const tickMajorColor = isDark ? 'rgba(255,255,255,0.34)' : 'rgba(15,23,42,0.32)'
        const tickMidColor = isDark ? 'rgba(255,255,255,0.22)' : 'rgba(15,23,42,0.2)'
        const tickMinorColor = isDark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.12)'
        const labelColor = isDark ? 'rgba(226,232,240,0.74)' : 'rgba(51,65,85,0.80)'
        const contentBg = isDark ? 'rgba(59,130,246,0.065)' : 'rgba(37,99,235,0.045)'

        const secToScreenX = (sec: number) => headerOffsetPx + sec * pxPerSec - sl

        const zeroX = secToScreenX(0)
        const endX = secToScreenX(contentEndSec)
        if (endX > clipLeft) {
          const fillStart = Math.max(clipLeft, zeroX)
          const fillWidth = Math.min(w, endX) - fillStart
          if (fillWidth > 0) {
            ctx.fillStyle = contentBg
            ctx.fillRect(fillStart, 0, fillWidth, h)
          }
        }

        const grid = pickRulerGrid(pxPerSec, fps)
        const startSec = Math.max(0, (clipLeft + sl - headerOffsetPx) / pxPerSec)
        const endSec = Math.max(0, (w + sl - headerOffsetPx) / pxPerSec)

        // 1. 次级 / 帧级细刻度
        const minorStart = Math.max(0, Math.floor(startSec / grid.minorSec) - 1)
        const minorEnd = Math.ceil(endSec / grid.minorSec) + 1
        ctx.beginPath()
        for (let i = minorStart; i <= minorEnd; i++) {
          const sec = i * grid.minorSec
          const x = Math.floor(secToScreenX(sec)) + 0.5
          if (x < clipLeft - 1 || x > w + 1) continue
          const isMajor = Math.abs(sec / grid.majorSec - Math.round(sec / grid.majorSec)) < 1e-3
          if (isMajor) continue
          const isMid =
            grid.midSec != null &&
            Math.abs(sec / grid.midSec - Math.round(sec / grid.midSec)) < 1e-3
          if (isMid) continue
          const tickH = grid.frameMode ? 5 : 4.5
          ctx.moveTo(x, h)
          ctx.lineTo(x, h - tickH)
        }
        ctx.strokeStyle = tickMinorColor
        ctx.lineWidth = 1
        ctx.stroke()

        // 2. 中刻度
        if (grid.midSec != null) {
          const midStart = Math.max(0, Math.floor(startSec / grid.midSec) - 1)
          const midEnd = Math.ceil(endSec / grid.midSec) + 1
          ctx.beginPath()
          for (let i = midStart; i <= midEnd; i++) {
            const sec = i * grid.midSec
            const isMajor = Math.abs(sec / grid.majorSec - Math.round(sec / grid.majorSec)) < 1e-3
            if (isMajor) continue
            const x = Math.floor(secToScreenX(sec)) + 0.5
            if (x < clipLeft - 1 || x > w + 1) continue
            ctx.moveTo(x, h)
            ctx.lineTo(x, h - 8.5)
          }
          ctx.strokeStyle = tickMidColor
          ctx.lineWidth = 1
          ctx.stroke()
        }

        // 3. 主刻度与时间码标签
        const majorStart = Math.max(0, Math.floor(startSec / grid.majorSec) - 1)
        const majorEnd = Math.ceil(endSec / grid.majorSec) + 1
        ctx.font = '500 11px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'
        ctx.textBaseline = 'top'
        ctx.textAlign = 'left'

        ctx.beginPath()
        for (let i = majorStart; i <= majorEnd; i++) {
          const sec = Math.round(i * grid.majorSec * 1000) / 1000
          const x = Math.floor(secToScreenX(sec)) + 0.5
          if (x < clipLeft - 48 || x > w + 48) continue
          if (x >= clipLeft) {
            ctx.moveTo(x, h)
            ctx.lineTo(x, h - 12)
          }
          ctx.fillStyle = labelColor
          const textX = Math.max(clipLeft + 4, x + 4)
          if (x >= clipLeft - 4 && textX < w - 12) {
            ctx.fillText(formatRulerLabel(sec, grid.majorSec, fps), textX, 4)
          }
        }
        ctx.strokeStyle = tickMajorColor
        ctx.lineWidth = 1
        ctx.stroke()

        // 4. 可选 Canvas 播放头（兼容未迁移至统一 DOM 播放头的调用方）
        if (showPlayhead) {
          const phX = secToScreenX(playheadSec)
          if (phX >= clipLeft - 6 && phX <= w + 6) {
            ctx.fillStyle = accent
            ctx.beginPath()
            ctx.moveTo(phX - 5.5, 0)
            ctx.lineTo(phX + 5.5, 0)
            ctx.lineTo(phX + 5.5, 7)
            ctx.lineTo(phX, 13)
            ctx.lineTo(phX - 5.5, 7)
            ctx.closePath()
            ctx.fill()
          }
        }

        ctx.restore()
      },
      [viewportWidth, headerOffsetPx, pxPerSec, fps, playheadSec, contentEndSec, showPlayhead, readLiveScroll]
    )

    useImperativeHandle(
      ref,
      () => ({
        redraw: (overrideScroll?: number) => {
          draw(overrideScroll)
        }
      }),
      [draw]
    )

    useEffect(() => {
      draw()
    }, [draw])

    useEffect(() => {
      const obs = new MutationObserver(() => draw())
      obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
      return () => obs.disconnect()
    }, [draw])

    useEffect(() => {
      return () => {
        scrubbingRef.current = false
        if (edgeRafRef.current) {
          cancelAnimationFrame(edgeRafRef.current)
          edgeRafRef.current = 0
        }
      }
    }, [])

    const stopEdgeAutoScroll = useCallback(() => {
      if (edgeRafRef.current) {
        cancelAnimationFrame(edgeRafRef.current)
        edgeRafRef.current = 0
      }
    }, [])

    const clientXToInfo = (clientX: number): { sec: number; viewportX: number } | null => {
      const el = canvasRef.current
      if (!el) return null
      const sl = readLiveScroll()
      const rect = el.getBoundingClientRect()
      const vx = Math.max(0, Math.min(rect.width, clientX - rect.left))
      const clipLeft = Math.max(0, headerOffsetPx - sl)
      if (!scrubbingRef.current && vx < clipLeft) return null
      const sec = Math.max(0, (vx + sl - headerOffsetPx) / Math.max(1, pxPerSec))
      return { sec, viewportX: vx }
    }

    const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (e.button !== 0) return
      const info = clientXToInfo(e.clientX)
      if (!info) return
      scrubbingRef.current = true
      latestClientXRef.current = e.clientX
      e.currentTarget.setPointerCapture(e.pointerId)
      onScrubStart?.()
      onScrubSec(info.sec)

      if (scrollContainerRef) {
        stopEdgeAutoScroll()
        const tickEdge = () => {
          if (!scrubbingRef.current) {
            edgeRafRef.current = 0
            return
          }
          const sc = scrollContainerRef.current
          if (sc) {
            const rect = sc.getBoundingClientRect()
            const margin = 36
            const cx = latestClientXRef.current
            let delta = 0
            if (cx > rect.right - margin) {
              delta = Math.min(26, (cx - (rect.right - margin)) * 0.45)
            } else if (cx < rect.left + margin) {
              delta = -Math.min(26, (rect.left + margin - cx) * 0.45)
            }
            if (Math.abs(delta) > 0.5) {
              const maxSl = Math.max(0, sc.scrollWidth - sc.clientWidth)
              const nextSl = Math.max(0, Math.min(maxSl, sc.scrollLeft + delta))
              if (Math.abs(nextSl - sc.scrollLeft) > 0.2) {
                sc.scrollLeft = nextSl
                draw(nextSl)
                const nextInfo = clientXToInfo(cx)
                if (nextInfo) {
                  onHoverChange?.(nextInfo)
                  onScrubSec(nextInfo.sec)
                }
              }
            }
          }
          edgeRafRef.current = requestAnimationFrame(tickEdge)
        }
        edgeRafRef.current = requestAnimationFrame(tickEdge)
      }
    }

    const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
      latestClientXRef.current = e.clientX
      const info = clientXToInfo(e.clientX)
      onHoverChange?.(info)
      if (scrubbingRef.current && info) {
        onScrubSec(info.sec)
      }
    }

    const endScrub = (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (!scrubbingRef.current) return
      scrubbingRef.current = false
      stopEdgeAutoScroll()
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
      onScrubEnd?.()
    }

    return (
      <canvas
        ref={canvasRef}
        style={{ width: Math.max(1, Math.floor(viewportWidth)), height: 30 }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endScrub}
        onPointerCancel={endScrub}
        onPointerLeave={() => {
          if (!scrubbingRef.current) onHoverChange?.(null)
        }}
        className="block cursor-ew-resize select-none"
      />
    )
  }
)

TimelineRulerCanvas.displayName = 'TimelineRulerCanvas'
