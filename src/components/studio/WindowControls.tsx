// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
import React, { useEffect, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { Copy, Minus, Moon, Square, Sun, X } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/popover'
import { isNativeHost as isTauriRuntime } from '@/shared/lib/compute'
import type { ThemeMode } from '@/hooks/useTheme'

interface Props {
  theme: ThemeMode
  onToggleTheme: () => void
}

export const WindowControls: React.FC<Props> = ({ theme, onToggleTheme }) => {
  const isDesktop = isTauriRuntime()
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    if (!isDesktop) return
    let disposed = false
    let unlisten: (() => void) | undefined
    try {
      const win = getCurrentWindow()
      void win
        .isMaximized()
        .then((val) => {
          if (!disposed) setMaximized(val)
        })
        .catch(() => {})
      void win
        .onResized(() => {
          void win
            .isMaximized()
            .then((val) => {
              if (!disposed) setMaximized(val)
            })
            .catch(() => {})
        })
        .then((fn) => {
          if (disposed) fn()
          else unlisten = fn
        })
        .catch(() => {})
    } catch {
      // non-tauri preview fallback
    }
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [isDesktop])

  const handleMinimize = () => {
    try {
      void getCurrentWindow().minimize()
    } catch {}
  }

  const handleMaximize = () => {
    try {
      void getCurrentWindow().toggleMaximize()
    } catch {}
  }

  const handleClose = () => {
    try {
      void getCurrentWindow().close()
    } catch {}
  }

  return (
    <div className="flex items-center gap-0.5 shrink-0" data-tauri-drag-region="false">
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label="切换浅色/深色主题"
            className="flex size-9 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-[var(--studio-surface-2)] hover:text-foreground cursor-pointer"
          >
            {theme === 'dark' ? <Sun className="size-[18px]" /> : <Moon className="size-[18px]" />}
          </button>
        </TooltipTrigger>
        <TooltipContent>{theme === 'dark' ? '切换浅色外观' : '切换深色外观'}</TooltipContent>
      </Tooltip>

      {isDesktop && (
        <>
          <div className="mx-1.5 h-4.5 w-px bg-[var(--studio-border)]" />

          <button
            type="button"
            onClick={handleMinimize}
            aria-label="最小化"
            className="flex h-9 w-10 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-[var(--studio-surface-2)] hover:text-foreground cursor-pointer"
          >
            <Minus className="size-4" />
          </button>
          <button
            type="button"
            onClick={handleMaximize}
            aria-label={maximized ? '还原窗口' : '最大化'}
            className="flex h-9 w-10 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-[var(--studio-surface-2)] hover:text-foreground cursor-pointer"
          >
            {maximized ? <Copy className="size-3.5 rotate-90" /> : <Square className="size-3.5" />}
          </button>
          <button
            type="button"
            onClick={handleClose}
            aria-label="关闭窗口"
            className="flex h-9 w-10 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-rose-600 hover:text-white cursor-pointer"
          >
            <X className="size-[18px]" />
          </button>
        </>
      )}
    </div>
  )
}
