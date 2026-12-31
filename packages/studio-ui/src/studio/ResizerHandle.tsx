import React, { useEffect, useRef, useState } from 'react'
import { cn } from '../lib/utils'

export interface ResizerHandleProps {
  orientation: 'vertical' | 'horizontal'
  valuePx: number
  minPx: number
  maxPx: number
  invertDelta?: boolean
  onResize: (nextPx: number) => void
  onReset: () => void
  tooltip?: string
}

/**
 * 共享专业分栏拖拽手柄：
 * 悬停高亮钴蓝细线 + 三点触感胶囊 + 拖拽时实时显示像素尺寸，双击恢复默认宽/高。
 */
export const ResizerHandle: React.FC<ResizerHandleProps> = ({
  orientation,
  valuePx,
  minPx,
  maxPx,
  invertDelta = false,
  onResize,
  onReset,
  tooltip
}) => {
  const [dragging, setDragging] = useState(false)
  const cleanupRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    return () => {
      cleanupRef.current?.()
      cleanupRef.current = null
    }
  }, [])

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    cleanupRef.current?.()
    const startPos = orientation === 'vertical' ? e.clientX : e.clientY
    const startVal = valuePx
    setDragging(true)

    const onMove = (ev: PointerEvent) => {
      const curPos = orientation === 'vertical' ? ev.clientX : ev.clientY
      const rawDelta = curPos - startPos
      const delta = invertDelta ? -rawDelta : rawDelta
      const clamped = Math.round(Math.max(minPx, Math.min(maxPx, startVal + delta)))
      onResize(clamped)
    }

    const cleanup = () => {
      setDragging(false)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', cleanup)
      window.removeEventListener('pointercancel', cleanup)
      if (cleanupRef.current === cleanup) cleanupRef.current = null
    }

    cleanupRef.current = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', cleanup)
    window.addEventListener('pointercancel', cleanup)
  }

  if (orientation === 'vertical') {
    return (
      <div
        title={tooltip || '左右拖动调节面板宽度（双击恢复默认）'}
        onPointerDown={handlePointerDown}
        onDoubleClick={onReset}
        className="group relative z-20 -mx-[3px] flex w-[7px] shrink-0 cursor-col-resize select-none touch-none items-center justify-center"
      >
        <div
          className={cn(
            'h-full transition-colors',
            dragging
              ? 'w-[2px] bg-[var(--studio-accent)]'
              : 'w-[1px] bg-[var(--studio-border)] group-hover:bg-[var(--studio-accent)]/70'
          )}
        />
        <div
          className={cn(
            'pointer-events-none absolute top-1/2 flex h-10 w-[5px] -translate-y-1/2 flex-col items-center justify-center gap-1 rounded-full border shadow-xs transition-all',
            dragging
              ? 'scale-110 border-[var(--studio-accent)] bg-[var(--studio-accent)] opacity-100'
              : 'border-[var(--studio-border-strong)] bg-[var(--studio-surface)] opacity-60 group-hover:border-[var(--studio-accent)]/70 group-hover:opacity-100'
          )}
        >
          {[0, 1, 2].map((i) => (
            <span
              key={i}
              className={cn('size-[2px] rounded-full', dragging ? 'bg-white' : 'bg-[var(--studio-ink-muted)]')}
            />
          ))}
        </div>
        {dragging && (
          <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 rounded-full bg-blue-600 px-2 py-0.5 font-mono text-[10px] font-semibold text-white shadow-md">
            {valuePx}px
          </span>
        )}
      </div>
    )
  }

  return (
    <div
      title={tooltip || '上下拖动调节时间轴高度（双击恢复默认）'}
      onPointerDown={handlePointerDown}
      onDoubleClick={onReset}
      className="group relative z-20 -my-[3px] flex h-[7px] w-full shrink-0 cursor-row-resize select-none touch-none items-center justify-center"
    >
      <div
        className={cn(
          'w-full transition-colors',
          dragging
            ? 'h-[2px] bg-[var(--studio-accent)]'
            : 'h-[1px] bg-[var(--studio-border)] group-hover:bg-[var(--studio-accent)]/70'
        )}
      />
      <div
        className={cn(
          'pointer-events-none absolute left-1/2 flex h-[5px] w-10 -translate-x-1/2 items-center justify-center gap-1 rounded-full border shadow-xs transition-all',
          dragging
            ? 'scale-110 border-[var(--studio-accent)] bg-[var(--studio-accent)] opacity-100'
            : 'border-[var(--studio-border-strong)] bg-[var(--studio-surface)] opacity-60 group-hover:border-[var(--studio-accent)]/70 group-hover:opacity-100'
        )}
      >
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className={cn('size-[2px] rounded-full', dragging ? 'bg-white' : 'bg-[var(--studio-ink-muted)]')}
          />
        ))}
      </div>
      {dragging && (
        <span className="pointer-events-none absolute -top-6 left-1/2 -translate-x-1/2 rounded-full bg-blue-600 px-2 py-0.5 font-mono text-[10px] font-semibold text-white shadow-md">
          {valuePx}px
        </span>
      )}
    </div>
  )
}
