import * as React from 'react'
import { cn } from '../lib/utils'

const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, type, ...props }, ref) => {
    return (
      <input
        type={type}
        ref={ref}
        data-slot="input"
        className={cn(
          'flex h-9.5 w-full rounded-xl border border-[var(--studio-border-strong)] bg-[var(--studio-surface-2)]/70 px-3 py-1.5 text-sm text-foreground placeholder:text-[var(--studio-ink-subtle)] outline-none transition-colors focus:border-[var(--studio-accent)] focus:bg-[var(--studio-surface)] disabled:cursor-not-allowed disabled:opacity-50',
          className
        )}
        {...props}
      />
    )
  }
)
Input.displayName = 'Input'

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  /** 启用底部可视化拖拽手柄，支持上下自由调整输入框高度 */
  resizable?: boolean
  defaultHeight?: number
  minHeight?: number
  maxHeight?: number
}

const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  (
    {
      className,
      resizable = false,
      defaultHeight = 136,
      minHeight = 92,
      maxHeight = 460,
      style,
      ...props
    },
    ref
  ) => {
    const [height, setHeight] = React.useState(defaultHeight)
    const [dragging, setDragging] = React.useState(false)
    const resizeCleanupRef = React.useRef<(() => void) | null>(null)

    React.useEffect(() => {
      return () => {
        resizeCleanupRef.current?.()
        resizeCleanupRef.current = null
      }
    }, [])

    const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return
      e.preventDefault()
      resizeCleanupRef.current?.()
      const startY = e.clientY
      const startH = height
      setDragging(true)

      const onMove = (ev: PointerEvent) => {
        const next = Math.max(minHeight, Math.min(maxHeight, Math.round(startH + (ev.clientY - startY))))
        setHeight(next)
      }
      const onUp = () => {
        setDragging(false)
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onUp)
        if (resizeCleanupRef.current === onUp) resizeCleanupRef.current = null
      }

      resizeCleanupRef.current = onUp
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onUp)
    }

    if (!resizable) {
      return (
        <textarea
          ref={ref}
          data-slot="textarea"
          style={style}
          className={cn(
            'flex min-h-[84px] w-full rounded-xl border border-[var(--studio-border-strong)] bg-[var(--studio-surface-2)]/70 px-3.5 py-2.5 text-sm leading-relaxed text-foreground placeholder:text-[var(--studio-ink-subtle)] outline-none transition-colors focus:border-[var(--studio-accent)] focus:bg-[var(--studio-surface)] disabled:cursor-not-allowed disabled:opacity-50 resize-none',
            className
          )}
          {...props}
        />
      )
    }

    return (
      <div
        className={cn(
          'flex w-full flex-col overflow-hidden rounded-xl border border-[var(--studio-border-strong)] bg-[var(--studio-surface-2)]/70 transition-colors focus-within:border-[var(--studio-accent)] focus-within:bg-[var(--studio-surface)]',
          dragging && 'border-[var(--studio-accent)] ring-1 ring-blue-500/20'
        )}
      >
        <textarea
          ref={ref}
          data-slot="textarea"
          style={{ ...style, height: `${height}px` }}
          className={cn(
            'w-full resize-none border-0 bg-transparent px-3.5 pt-2.5 pb-1 text-sm leading-relaxed text-foreground placeholder:text-[var(--studio-ink-subtle)] outline-none disabled:cursor-not-allowed disabled:opacity-50',
            className
          )}
          {...props}
        />
        <div
          onPointerDown={startResize}
          onDoubleClick={() => setHeight(defaultHeight)}
          title="上下拖动调整输入框高度（双击重置）"
          className="group flex h-4 shrink-0 cursor-ns-resize select-none items-center justify-center border-t border-[var(--studio-border)]/55 bg-[var(--studio-surface-2)]/40 transition-colors hover:bg-[var(--studio-surface-3)]/70"
        >
          <span
            className={cn(
              'h-1 w-9 rounded-full transition-colors',
              dragging
                ? 'bg-[var(--studio-accent)]'
                : 'bg-[var(--studio-border-strong)] group-hover:bg-[var(--studio-accent)]/80'
            )}
          />
        </div>
      </div>
    )
  }
)
Textarea.displayName = 'Textarea'

export { Input, Textarea }
