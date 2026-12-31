import React, { useEffect, useState } from 'react'
import { Clapperboard, Film, Smartphone, Sparkles } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { PROJECT_TEMPLATES } from '@/shared/lib/directorHelpers'
import { useStudioStore } from '@/stores/useStudioStore'
import { cn } from '@/lib/utils'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialTemplate?: string
}

const QUICK_RATIOS = [
  { value: '16:9', label: '16:9 横屏' },
  { value: '9:16', label: '9:16 竖屏' },
  { value: '1:1', label: '1:1 方形' },
  { value: '4:3', label: '4:3 复古' },
  { value: '21:9', label: '21:9 电影' }
]

const TPL_ICONS: Record<string, React.ReactNode> = {
  comic_r2v: <Sparkles className="size-5" />,
  cinema_fl2v: <Film className="size-5" />,
  vertical_short: <Smartphone className="size-5" />,
  blank: <Clapperboard className="size-5" />
}

export const CreateProjectDialog: React.FC<Props> = ({ open, onOpenChange, initialTemplate }) => {
  const createProject = useStudioStore((s) => s.createProject)

  const [title, setTitle] = useState('')
  const [template, setTemplate] = useState(initialTemplate || 'comic_r2v')
  const [aspectRatio, setAspectRatio] = useState('16:9')
  const [creating, setCreating] = useState(false)

  useEffect(() => {
    if (open) {
      const tpl = initialTemplate || 'comic_r2v'
      setTemplate(tpl)
      setAspectRatio(tpl === 'vertical_short' ? '9:16' : '16:9')
      setTitle('')
    }
  }, [open, initialTemplate])

  const handleSelectTemplate = (key: string) => {
    setTemplate(key)
    if (key === 'vertical_short') setAspectRatio('9:16')
    else if (aspectRatio === '9:16') setAspectRatio('16:9')
  }

  const handleCreate = async () => {
    if (creating) return
    setCreating(true)
    try {
      const ok = await createProject(title.trim() || '未命名影片', template, aspectRatio)
      if (ok) onOpenChange(false)
    } finally {
      setCreating(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !creating && onOpenChange(next)}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>新建创作项目</DialogTitle>
          <DialogDescription>选择项目模板与画幅比例，创建后立即进入沉浸式导演工作台</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-5 pt-2">
          <div className="flex flex-col gap-2">
            <label className="text-sm font-semibold text-foreground">项目名称</label>
            <Input
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void handleCreate()
                }
              }}
              placeholder="例如：雨夜霓虹短片、品牌宣传片…"
              className="h-10.5 text-sm"
            />
          </div>

          <div className="flex flex-col gap-2">
            <label className="text-sm font-semibold text-foreground">初始模板</label>
            <div className="grid grid-cols-2 gap-2.5">
              {PROJECT_TEMPLATES.map((tpl) => {
                const active = template === tpl.key
                return (
                  <button
                    key={tpl.key}
                    type="button"
                    onClick={() => handleSelectTemplate(tpl.key)}
                    className={cn(
                      'flex items-start gap-3 rounded-xl border p-3.5 text-left transition cursor-pointer',
                      active
                        ? 'border-[var(--studio-accent)] bg-blue-500/8 ring-1 ring-blue-500/20'
                        : 'border-[var(--studio-border)] bg-[var(--studio-surface-2)]/50 hover:bg-[var(--studio-surface-2)]'
                    )}
                  >
                    <div
                      className={cn(
                        'flex size-10 shrink-0 items-center justify-center rounded-xl',
                        active
                          ? 'bg-[var(--studio-accent)] text-white'
                          : 'bg-[var(--studio-surface)] text-muted-foreground border border-[var(--studio-border)]'
                      )}
                    >
                      {TPL_ICONS[tpl.key]}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-semibold text-foreground">{tpl.label}</div>
                      <div className="mt-1 text-xs leading-relaxed text-muted-foreground">{tpl.desc}</div>
                    </div>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <label className="text-sm font-semibold text-foreground">画幅比例</label>
            <div className="grid grid-cols-5 gap-2">
              {QUICK_RATIOS.map((r) => (
                <button
                  key={r.value}
                  type="button"
                  onClick={() => setAspectRatio(r.value)}
                  className={cn(
                    'rounded-xl border py-2 text-[13px] font-medium transition cursor-pointer',
                    aspectRatio === r.value
                      ? 'border-transparent bg-[var(--studio-primary)] text-[var(--studio-primary-ink)] shadow-xs'
                      : 'border-[var(--studio-border)] bg-[var(--studio-surface-2)]/60 text-muted-foreground hover:text-foreground'
                  )}
                >
                  {r.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="secondary" size="default" disabled={creating} onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button size="default" disabled={creating} onClick={() => void handleCreate()}>
            {creating ? '创建中…' : '创建并进入项目'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
