import React, { useEffect, useState } from 'react'
import { ImageOff, RefreshCw } from 'lucide-react'
import { cn } from '../lib/utils'

export interface StudioImageProps extends React.ImgHTMLAttributes<HTMLImageElement> {
  /** 主地址加载失败时的备选地址（例如缩略图丢失时自动回退原图） */
  fallbackSrc?: string | null
  /** 加载失败时展示的简短文案 */
  fallbackLabel?: string
  /** 紧凑模式（适用于小尺寸缩略图或角标，隐藏长文案与重试按钮） */
  compact?: boolean
  /** 加载失败时是否显示「重试」操作 */
  allowRetry?: boolean
  /** 加载失败占位容器额外类名 */
  fallbackClassName?: string
  /** 最终加载失败回调 */
  onLoadFailed?: () => void
}

function withRetryParam(url: string, retrySeq: number): string {
  if (!url || retrySeq <= 0) return url
  const sep = url.includes('?') ? '&' : '?'
  return `${url}${sep}_r=${retrySeq}`
}

/**
 * 统一图片渲染组件（亮/暗双主题自适应）：
 * - 支持缩略图失败自动回退原图 (`fallbackSrc`)
 * - 彻底替换浏览器原生破图图标，展示干净的失败占位态与一键重试
 */
export const StudioImage: React.FC<StudioImageProps> = ({
  src,
  fallbackSrc,
  fallbackLabel = '图片加载失败',
  compact = false,
  allowRetry = true,
  fallbackClassName,
  onLoadFailed,
  className,
  alt = '',
  onError,
  onLoad,
  ...rest
}) => {
  const [usedFallback, setUsedFallback] = useState(false)
  const [failed, setFailed] = useState(false)
  const [retrySeq, setRetrySeq] = useState(0)

  useEffect(() => {
    setUsedFallback(false)
    setFailed(false)
    setRetrySeq(0)
  }, [src, fallbackSrc])

  const effectiveBase = !usedFallback ? src || fallbackSrc || '' : fallbackSrc || ''
  const activeUrl = effectiveBase ? withRetryParam(effectiveBase, retrySeq) : ''

  if (!activeUrl || failed) {
    const canRetry = Boolean(allowRetry && !compact && (src || fallbackSrc))
    const triggerRetry = (e: React.SyntheticEvent) => {
      e.preventDefault()
      e.stopPropagation()
      setUsedFallback(false)
      setFailed(false)
      setRetrySeq((n) => n + 1)
    }

    return (
      <div
        role="img"
        aria-label={alt || fallbackLabel}
        className={cn(
          'flex size-full flex-col items-center justify-center gap-1.5 bg-[var(--studio-surface-2)]/90 text-center text-muted-foreground select-none',
          compact ? 'p-1.5' : 'p-3',
          fallbackClassName
        )}
      >
        <div
          className={cn(
            'flex items-center justify-center rounded-lg bg-black/6 text-muted-foreground/80 dark:bg-white/8',
            compact ? 'size-7' : 'size-10'
          )}
        >
          <ImageOff className={cn(compact ? 'size-3.5' : 'size-5')} />
        </div>
        {!compact && (
          <span className="max-w-full truncate px-2 text-xs font-medium text-muted-foreground">
            {fallbackLabel}
          </span>
        )}
        {canRetry && (
          <span
            role="button"
            tabIndex={0}
            onClick={triggerRetry}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') triggerRetry(e)
            }}
            className="mt-0.5 inline-flex items-center gap-1 rounded-full border border-[var(--studio-border-strong)] bg-[var(--studio-surface)] px-2.5 py-0.5 text-[11px] font-medium text-foreground shadow-xs transition hover:border-[var(--studio-accent)] hover:text-[var(--studio-accent)] cursor-pointer"
          >
            <RefreshCw className="size-3" />
            重试
          </span>
        )}
      </div>
    )
  }

  return (
    <img
      {...rest}
      src={activeUrl}
      alt={alt}
      className={className}
      onLoad={(e) => {
        setFailed(false)
        onLoad?.(e)
      }}
      onError={(e) => {
        if (!usedFallback && src && fallbackSrc && fallbackSrc !== src) {
          setUsedFallback(true)
          return
        }
        setFailed(true)
        onLoadFailed?.()
        onError?.(e)
      }}
    />
  )
}
