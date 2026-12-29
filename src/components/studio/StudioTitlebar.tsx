import { ComputeButton } from '@/features/kit/ComputeSwitch'
// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
import React, { useEffect, useState } from 'react'
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Copy,
  Download,
  Film,
  FolderArchive,
  FolderOpen,
  Keyboard,
  Loader2,
  MoreHorizontal,
  Play,
  Redo2,
  SlidersHorizontal,
  Sparkles,
  Square,
  Undo2
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger, Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/popover'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/menus'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Separator } from '@/components/ui/primitives'
import { VramGaugePill } from '@/components/studio/VramGaugePill'
import { WindowControls } from '@/components/studio/WindowControls'
import { ExportMovieDialog } from '@/features/director/ExportMovieDialog'
import { isTauriRuntime, telaApi } from '@/shared/lib/telaBridge'
import {
  ASPECT_RATIO_OPTIONS,
  computeCanvasDimensions,
  detectMatchingPreset,
  getActiveShotTake,
  QUALITY_PRESETS
} from '@/shared/lib/directorHelpers'
import { useStudioStore } from '@/stores/useStudioStore'
import type { DirectorAudioMode } from '@/shared/types/director'
import type { ThemeMode } from '@/hooks/useTheme'
import { cn } from '@/lib/utils'

interface Props {
  theme: ThemeMode
  onToggleTheme: () => void
  onOpenAdvanced: () => void
}

export const StudioTitlebar: React.FC<Props> = ({ theme, onToggleTheme, onOpenAdvanced }) => {
  const project = useStudioStore((s) => s.activeProject)
  const doctor = useStudioStore((s) => s.doctor)
  const liveJobs = useStudioStore((s) => s.liveJobs)
  const mvBatchProjectId = useStudioStore((s) => s.mvBatchProjectId)
  const dirty = useStudioStore((s) => s.dirty)
  const saving = useStudioStore((s) => s.saving)
  const canUndo = useStudioStore((s) => s.undoStack.length > 0)
  const canRedo = useStudioStore((s) => s.redoStack.length > 0)
  const undo = useStudioStore((s) => s.undo)
  const redo = useStudioStore((s) => s.redo)
  const goHome = useStudioStore((s) => s.goHome)
  const updateProject = useStudioStore((s) => s.updateProject)
  const duplicateProject = useStudioStore((s) => s.duplicateProject)
  const runBatch = useStudioStore((s) => s.runBatch)
  const upscaleBatch = useStudioStore((s) => s.upscaleBatch)
  const cancelRender = useStudioStore((s) => s.cancelRender)
  const pushToast = useStudioStore((s) => s.pushToast)

  const [canvasOpen, setCanvasOpen] = useState(false)
  const [presetOpen, setPresetOpen] = useState(false)
  const [batchUpscaleOpen, setBatchUpscaleOpen] = useState(false)
  const [batchUpscaler, setBatchUpscaler] = useState<string>('relayvsr')
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [exportDialogOpen, setExportDialogOpen] = useState(false)
  const [batchSubmitting, setBatchSubmitting] = useState(false)

  useEffect(() => {
    if (project) setTitleDraft(project.title)
  }, [project?.id, project?.title])

  if (!project) return null

  const activeJobCount = Object.values(liveJobs).filter(
    (j) => j.status === 'queued' || j.status === 'in_progress' || j.status === 'saving'
  ).length
  const isBusy = activeJobCount > 0 || batchSubmitting || mvBatchProjectId === project.id
  const hasRenderedShots = Boolean(project.shots.some((s) => s.takes.length > 0))
  const unrenderedIds = project.shots.filter((s) => s.takes.length === 0).map((s) => s.id)
  const selectedIds = project.shots.filter((s) => s.selectedForRun).map((s) => s.id)
  const defaultBatchTargets = selectedIds.length > 0 ? selectedIds : project.shots.map((s) => s.id)

  const inv = doctor?.inventory
  const availableUpscalers: Array<{ key: string; label: string; tag: string }> = [
    ...(inv?.hasRelayvsr ? [{ key: 'relayvsr', label: 'RelayVSR 极速', tag: '2x' }] : []),
    ...(inv?.hasRelayvsrX4 ? [{ key: 'relayvsr-x4', label: 'RelayVSR 极速', tag: '4x' }] : []),
    ...(inv?.hasSeedvr23b || inv?.hasSeedvr2 ? [{ key: 'seedvr2', label: 'SeedVR2 3B 质感', tag: '2x' }] : []),
    ...(inv?.hasSeedvr27b ? [{ key: 'seedvr2-7b', label: 'SeedVR2 7B Sharp', tag: '2x' }] : [])
  ]
  const effectiveBatchUpscaler = availableUpscalers.some((u) => u.key === batchUpscaler)
    ? batchUpscaler
    : availableUpscalers[0]?.key || 'relayvsr'

  const allRenderedItems = project.shots
    .map((s) => {
      const t = getActiveShotTake(s)
      return t ? { shotId: s.id, takeId: t.id, take: t, selected: s.selectedForRun } : null
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x))
  const unupscaledItems = allRenderedItems.filter(
    (x) => x.take.compareKind !== 'upscale' && !x.take.preset?.startsWith('upscale:')
  )
  const selectedRenderedItems = allRenderedItems.filter((x) => x.selected)

  const handleBatchUpscale = async (items: Array<{ shotId: string; takeId: string }>) => {
    if (!items.length) {
      pushToast('info', '没有可超清放大的已出片分镜')
      return
    }
    setBatchUpscaleOpen(false)
    setBatchSubmitting(true)
    try {
      await upscaleBatch(items, effectiveBatchUpscaler)
    } finally {
      setBatchSubmitting(false)
    }
  }

  const dims = computeCanvasDimensions(
    project.canvas.aspectRatio,
    project.canvas.megapixels,
    project.canvas.customWidth,
    project.canvas.customHeight
  )
  const effectivePresetKey =
    project.pipeline.preset === 'custom'
      ? 'custom'
      : detectMatchingPreset(project.pipeline)
  const isCustomPreset = effectivePresetKey === 'custom'
  const activePreset =
    QUALITY_PRESETS.find((q) => q.key === effectivePresetKey) || null

  const commitTitle = () => {
    setEditingTitle(false)
    const clean = titleDraft.trim()
    if (clean && clean !== project.title) {
      updateProject((p) => ({ ...p, title: clean }), true)
    } else {
      setTitleDraft(project.title)
    }
  }

  const handleExportPack = async () => {
    const targetPath = await telaApi.pickExportPackPath(project.title || 'project')
    if (!targetPath) return
    try {
      await telaApi.exportProjectPack(project.id, targetPath)
      pushToast('success', '导演工程包已备份导出')
    } catch (err) {
      pushToast('error', String(err))
    }
  }

  const handleBatchRun = async (targets: string[]) => {
    if (doctor && !doctor.inventory.videoReady) {
      pushToast('error', '请先在「模型中心」安装或关联视频核心模型')
      void goHome('models')
      return
    }
    if (!targets.length) {
      pushToast('info', '没有需要生成的目标分镜')
      return
    }
    setBatchSubmitting(true)
    try {
      await runBatch(targets)
    } finally {
      setBatchSubmitting(false)
    }
  }

  const setAllSelected = (val: boolean) => {
    updateProject((p) => ({
      ...p,
      shots: p.shots.map((s) => ({ ...s, selectedForRun: val }))
    }))
  }

  return (
    <header
      data-tauri-drag-region
      className="flex h-14 shrink-0 select-none items-center justify-between gap-2 border-b border-[var(--studio-border)] bg-[var(--studio-surface)] pl-3 pr-2"
    >
      {/* 左侧：返回主界面 + 沉浸式项目标题 + 撤销重做 + 快捷菜单 */}
      <div className="flex items-center gap-1.5 min-w-0">
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={() => void goHome('projects')}
              className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--studio-border)] bg-[var(--studio-surface-2)] px-3.5 text-[13.5px] font-semibold text-foreground transition-colors hover:bg-[var(--studio-surface-3)] cursor-pointer shrink-0"
            >
              <ArrowLeft className="size-4.5" />
              <span>返回</span>
            </button>
          </TooltipTrigger>
          <TooltipContent>自动保存并返回项目列表</TooltipContent>
        </Tooltip>

        <div className="mx-0.5 h-5 w-px bg-[var(--studio-border)] shrink-0" />

        {/* 内联可编辑项目名 */}
        {editingTitle ? (
          <Input
            autoFocus
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                commitTitle()
              } else if (e.key === 'Escape') {
                setTitleDraft(project.title)
                setEditingTitle(false)
              }
            }}
            className="h-8.5 w-44 text-[14.5px] font-semibold"
          />
        ) : (
          <button
            type="button"
            title="点击重命名项目"
            onClick={() => setEditingTitle(true)}
            className="max-w-[180px] truncate rounded-lg px-2 py-1 text-[15px] font-semibold text-foreground transition-colors hover:bg-[var(--studio-surface-2)] cursor-text"
          >
            {project.title}
          </button>
        )}

        <span className="hidden 2xl:inline text-xs text-muted-foreground shrink-0">
          {saving ? '保存中…' : dirty ? '待保存' : '已保存'}
        </span>

        {/* 撤销 / 重做 */}
        <div className="hidden sm:flex items-center gap-0.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-sm" disabled={!canUndo} onClick={undo} aria-label="撤销">
                <Undo2 />
              </Button>
            </TooltipTrigger>
            <TooltipContent>撤销 (Ctrl+Z)</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-sm" disabled={!canRedo} onClick={redo} aria-label="重做">
                <Redo2 />
              </Button>
            </TooltipTrigger>
            <TooltipContent>重做 (Ctrl+Y)</TooltipContent>
          </Tooltip>
        </div>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="项目菜单">
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem onClick={() => setEditingTitle(true)}>
              重命名当前项目
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => void duplicateProject(project.id)}>
              <Copy className="text-muted-foreground" />
              创建项目副本
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => void handleExportPack()}>
              <FolderArchive className="text-muted-foreground" />
              备份为工程包 (.zip)
            </DropdownMenuItem>
            {isTauriRuntime() && (
              <DropdownMenuItem onClick={() => void telaApi.openProjectFolder(project.id)}>
                <FolderOpen className="text-muted-foreground" />
                打开项目文件夹
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => setShortcutsOpen(true)}>
              <Keyboard className="text-muted-foreground" />
              快捷键说明
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* 弹性拖拽区 */}
      <div data-tauri-drag-region className="h-full flex-1 min-w-3" />

      {/* 中间：创作台悬浮参数胶囊 */}
      <div className="hidden md:flex items-center gap-2">
        <Popover open={canvasOpen} onOpenChange={setCanvasOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="inline-flex h-9 items-center gap-2 rounded-full border border-[var(--studio-border)] bg-[var(--studio-surface-2)] px-3.5 text-[13px] font-medium text-foreground transition-colors hover:bg-[var(--studio-surface-3)] cursor-pointer"
            >
              <span className="font-semibold">{project.canvas.aspectRatio}</span>
              <span className="font-mono text-xs text-muted-foreground tabular-nums">
                {dims.width}×{dims.height}
              </span>
              <span className="text-xs text-muted-foreground tabular-nums">
                {project.canvas.fps}fps
              </span>
              <ChevronDown className="size-3.5 opacity-60" />
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-84 p-4 flex flex-col gap-3.5">
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between text-[13px]">
                <span className="font-semibold text-foreground">画幅比例</span>
                <span className="font-mono text-xs text-muted-foreground tabular-nums">
                  {dims.width}×{dims.height}
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {ASPECT_RATIO_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() =>
                      updateProject((p) => ({
                        ...p,
                        canvas: { ...p.canvas, aspectRatio: opt.value }
                      }))
                    }
                    className={cn(
                      'rounded-lg py-2 text-xs font-medium transition cursor-pointer',
                      project.canvas.aspectRatio === opt.value
                        ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]'
                        : 'bg-[var(--studio-surface-2)] text-muted-foreground hover:text-foreground'
                    )}
                  >
                    {opt.value === 'custom' ? '自定义' : opt.value}
                  </button>
                ))}
              </div>
            </div>

            {project.canvas.aspectRatio !== 'custom' ? (
              <div className="flex flex-col gap-2">
                <span className="text-[13px] font-semibold text-foreground">分辨率清晰度</span>
                <div className="grid grid-cols-4 gap-1.5">
                  {[
                    { v: 0.3, l: '标清' },
                    { v: 0.45, l: '480p' },
                    { v: 0.72, l: '720p' },
                    { v: 0.96, l: '1K' }
                  ].map((mp) => (
                    <button
                      key={mp.v}
                      type="button"
                      onClick={() =>
                        updateProject((p) => ({
                          ...p,
                          canvas: { ...p.canvas, megapixels: mp.v }
                        }))
                      }
                      className={cn(
                        'rounded-lg py-2 text-xs font-medium transition cursor-pointer',
                        Math.abs(project.canvas.megapixels - mp.v) < 0.08
                          ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]'
                          : 'bg-[var(--studio-surface-2)] text-muted-foreground hover:text-foreground'
                      )}
                    >
                      {mp.l}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2.5">
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs text-muted-foreground">宽度（32 倍数）</span>
                  <Input
                    type="number"
                    step={32}
                    min={256}
                    max={2048}
                    value={project.canvas.customWidth}
                    onChange={(e) =>
                      updateProject((p) => ({
                        ...p,
                        canvas: { ...p.canvas, customWidth: Number(e.target.value) || 864 }
                      }))
                    }
                  />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs text-muted-foreground">高度（32 倍数）</span>
                  <Input
                    type="number"
                    step={32}
                    min={256}
                    max={2048}
                    value={project.canvas.customHeight}
                    onChange={(e) =>
                      updateProject((p) => ({
                        ...p,
                        canvas: { ...p.canvas, customHeight: Number(e.target.value) || 480 }
                      }))
                    }
                  />
                </label>
              </div>
            )}

            <Separator />

            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-2">
                <span className="text-[13px] font-semibold text-foreground">AI 同步配音</span>
                <div className="grid grid-cols-2 gap-1">
                  {(
                    [
                      { v: 'generate', l: '开启' },
                      { v: 'mute', l: '静音' }
                    ] as Array<{ v: DirectorAudioMode; l: string }>
                  ).map((am) => {
                    const active =
                      am.v === 'mute'
                        ? project.canvas.audioMode === 'mute'
                        : project.canvas.audioMode !== 'mute'
                    return (
                      <button
                        key={am.v}
                        type="button"
                        onClick={() =>
                          updateProject((p) => ({
                            ...p,
                            canvas: { ...p.canvas, audioMode: am.v }
                          }))
                        }
                        className={cn(
                          'rounded-lg py-1.5 text-xs font-medium transition cursor-pointer',
                          active
                            ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]'
                            : 'bg-[var(--studio-surface-2)] text-muted-foreground hover:text-foreground'
                        )}
                      >
                        {am.l}
                      </button>
                    )
                  })}
                </div>
              </div>
              <div className="flex flex-col gap-2">
                <span className="text-[13px] font-semibold text-foreground">帧率</span>
                <div className="grid grid-cols-2 gap-1">
                  {[24, 30].map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() =>
                        updateProject((p) => ({
                          ...p,
                          canvas: { ...p.canvas, fps: f }
                        }))
                      }
                      className={cn(
                        'rounded-lg py-1.5 text-xs font-medium tabular-nums transition cursor-pointer',
                        project.canvas.fps === f
                          ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]'
                          : 'bg-[var(--studio-surface-2)] text-muted-foreground'
                      )}
                    >
                      {f}fps
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </PopoverContent>
        </Popover>

        <Popover open={presetOpen} onOpenChange={setPresetOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              className={cn(
                'inline-flex h-9 items-center gap-2 rounded-full border px-3.5 text-[13px] font-medium transition-colors cursor-pointer',
                isCustomPreset
                  ? 'border-[var(--studio-accent)]/60 bg-blue-500/10 text-foreground hover:bg-blue-500/15'
                  : 'border-[var(--studio-border)] bg-[var(--studio-surface-2)] text-foreground hover:bg-[var(--studio-surface-3)]'
              )}
            >
              {isCustomPreset ? (
                <SlidersHorizontal className="size-3.5 text-[var(--studio-accent)]" />
              ) : (
                <Sparkles className="size-4 text-[var(--studio-accent)]" />
              )}
              <span>{activePreset ? activePreset.label : '自定义模式'}</span>
              <ChevronDown className="size-3.5 opacity-60" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="center" className="w-84 p-3 flex flex-col gap-2">
            <div className="flex items-center justify-between px-1">
              <span className="text-xs font-semibold text-muted-foreground">出片模式</span>
              {isCustomPreset && (
                <span className="rounded-full bg-blue-500/12 px-2 py-0.5 text-[11px] font-medium text-[var(--studio-accent)]">
                  已自定义 · 点预设可切回
                </span>
              )}
            </div>
            {QUALITY_PRESETS.map((preset) => {
              const active = !isCustomPreset && effectivePresetKey === preset.key
              return (
                <button
                  key={preset.key}
                  type="button"
                  onClick={() => {
                    updateProject((p) => ({ ...p, pipeline: { ...p.pipeline, ...preset.patch } }))
                    setPresetOpen(false)
                  }}
                  className={cn(
                    'flex w-full items-start gap-3 rounded-xl border p-2.5 text-left transition cursor-pointer',
                    active
                      ? 'border-[var(--studio-accent)] bg-blue-500/8'
                      : 'border-[var(--studio-border)] bg-[var(--studio-surface-2)]/50 hover:bg-[var(--studio-surface-2)]'
                  )}
                >
                  <span
                    className={cn(
                      'mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-bold',
                      active
                        ? 'bg-[var(--studio-accent)] text-white'
                        : 'bg-[var(--studio-surface-3)] text-muted-foreground'
                    )}
                  >
                    {active ? <Check className="size-3.5" /> : preset.badge}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-foreground">{preset.label}</span>
                      <span className="font-mono text-[10.5px] text-muted-foreground">
                        {preset.summary}
                      </span>
                    </div>
                    <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                      {preset.desc}
                    </div>
                  </div>
                </button>
              )
            })}

            <div className="mt-0.5 border-t border-[var(--studio-border)] pt-2">
              <button
                type="button"
                onClick={() => {
                  setPresetOpen(false)
                  onOpenAdvanced()
                }}
                className={cn(
                  'flex w-full items-center justify-between gap-2.5 rounded-xl border px-3 py-2.5 text-left transition cursor-pointer',
                  isCustomPreset
                    ? 'border-[var(--studio-accent)] bg-blue-500/8'
                    : 'border-dashed border-[var(--studio-border-strong)] bg-[var(--studio-surface-2)]/35 hover:border-[var(--studio-accent)]/60 hover:bg-[var(--studio-surface-2)]'
                )}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <SlidersHorizontal className="size-4 shrink-0 text-[var(--studio-accent)]" />
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-foreground">
                      {isCustomPreset ? '调整自定义参数' : '自定义高级参数…'}
                    </div>
                    <div className="truncate font-mono text-[11px] text-muted-foreground">
                      {project.pipeline.useTurboLora
                        ? `极速加速 · ${project.pipeline.turboEngine || 'auto'}`
                        : `${project.pipeline.steps}步 · CFG ${project.pipeline.cfg} · ${project.pipeline.sampler}`}
                    </div>
                  </div>
                </div>
                <span className="shrink-0 text-xs font-medium text-[var(--studio-accent)]">
                  打开
                </span>
              </button>
            </div>
          </PopoverContent>
        </Popover>
      </div>

      {/* 右侧弹性拖拽区 */}
      <div data-tauri-drag-region className="h-full flex-1 min-w-3" />

      {/* 右侧：GPU/VRAM 仪表 + 批量超清 + 导出 + 批量生成主按钮 + 窗口按钮 */}
      <div className="flex items-center gap-2 shrink-0">
        <ComputeButton />
          <VramGaugePill />

        {availableUpscalers.length > 0 && (
          <Popover open={batchUpscaleOpen} onOpenChange={setBatchUpscaleOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                disabled={!hasRenderedShots || isBusy}
                title="批量对多个分镜执行超清放大"
                className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--studio-border)] bg-[var(--studio-surface-2)] px-3.5 text-[13px] font-semibold text-foreground transition-colors hover:bg-[var(--studio-surface-3)] disabled:opacity-40 cursor-pointer"
              >
                <Sparkles className="size-4 text-[var(--studio-accent)]" />
                <span className="hidden lg:inline">批量超清</span>
                <ChevronDown className="size-3.5 opacity-60" />
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72 p-3 flex flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-semibold text-muted-foreground">选择放大算法</span>
                <div className="grid grid-cols-2 gap-1.5">
                  {availableUpscalers.map((u) => {
                    const active = effectiveBatchUpscaler === u.key
                    return (
                      <button
                        key={u.key}
                        type="button"
                        onClick={() => setBatchUpscaler(u.key)}
                        className={cn(
                          'flex items-center justify-between gap-1 rounded-lg border px-2.5 py-1.5 text-left text-xs font-medium transition cursor-pointer',
                          active
                            ? 'border-[var(--studio-accent)] bg-blue-500/10 text-foreground font-semibold'
                            : 'border-[var(--studio-border)] bg-[var(--studio-surface-2)]/60 text-muted-foreground hover:text-foreground'
                        )}
                      >
                        <span className="truncate">{u.label}</span>
                        <span className="shrink-0 font-mono text-[10.5px] opacity-80">{u.tag}</span>
                      </button>
                    )
                  })}
                </div>
              </div>

              <Separator />

              <div className="flex flex-col gap-1.5">
                <Button
                  size="sm"
                  variant="default"
                  disabled={unupscaledItems.length === 0}
                  onClick={() =>
                    void handleBatchUpscale(
                      unupscaledItems.map(({ shotId, takeId }) => ({ shotId, takeId }))
                    )
                  }
                  className="w-full justify-between"
                >
                  <span>仅超清未放大分镜</span>
                  <span className="font-mono text-xs opacity-85">{unupscaledItems.length} 镜</span>
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={selectedRenderedItems.length === 0}
                  onClick={() =>
                    void handleBatchUpscale(
                      selectedRenderedItems.map(({ shotId, takeId }) => ({ shotId, takeId }))
                    )
                  }
                  className="w-full justify-between"
                >
                  <span>超清已勾选已出片分镜</span>
                  <span className="font-mono text-xs opacity-80">
                    {selectedRenderedItems.length} 镜
                  </span>
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={allRenderedItems.length === 0}
                  onClick={() =>
                    void handleBatchUpscale(
                      allRenderedItems.map(({ shotId, takeId }) => ({ shotId, takeId }))
                    )
                  }
                  className="w-full justify-between"
                >
                  <span>全部已出片分镜重新超清</span>
                  <span className="font-mono text-xs opacity-75">{allRenderedItems.length} 镜</span>
                </Button>
              </div>
            </PopoverContent>
          </Popover>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              disabled={!hasRenderedShots}
              className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--studio-border)] bg-[var(--studio-surface-2)] px-3.5 text-[13px] font-semibold text-foreground transition-colors hover:bg-[var(--studio-surface-3)] disabled:opacity-40 cursor-pointer"
            >
              <Film className="size-4" />
              <span className="hidden lg:inline">导出</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <DropdownMenuItem onClick={() => setExportDialogOpen(true)}>
              <Film className="size-4 text-[var(--studio-accent)]" />
              <div className="flex flex-col">
                <span className="font-semibold">合并导出完整视频 (MP4)</span>
                <span className="text-xs text-muted-foreground">支持 1080p / 2x 超清与音轨选项</span>
              </div>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => void handleExportPack()}>
              <Download className="size-4 text-muted-foreground" />
              <div className="flex flex-col">
                <span className="font-semibold">备份工程包 (.mmxpack.zip)</span>
                <span className="text-xs text-muted-foreground">含素材、分镜配置与全部成片</span>
              </div>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        {isBusy ? (
          <div className="flex items-center gap-1.5">
            <Button size="pill" variant="secondary" disabled className="opacity-90">
              <Loader2 className="animate-spin text-[var(--studio-accent)]" />
              {project.syncToAudio
                ? 'MV 已出片 ' + (project.shots.length - unrenderedIds.length) + '/' + project.shots.length
                : '生成中 (' + Math.max(1, activeJobCount) + ')'}
            </Button>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="icon"
                  variant="destructive"
                  className="rounded-full"
                  onClick={() => void cancelRender()}
                  aria-label="停止生成"
                >
                  <Square className="size-3.5 fill-current" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>停止当前生成任务</TooltipContent>
            </Tooltip>
          </div>
        ) : (
          <div className="inline-flex items-center rounded-full bg-[var(--studio-primary)] text-[var(--studio-primary-ink)] shadow-xs overflow-hidden">
            <button
              type="button"
              onClick={() => void handleBatchRun(defaultBatchTargets)}
              className="inline-flex h-9 items-center gap-1.5 pl-4 pr-2.5 text-[13.5px] font-semibold transition hover:opacity-90 cursor-pointer"
              title="批量生成已勾选分镜"
            >
              <Play className="size-3.5 fill-current" />
              <span>
                {project.syncToAudio ? '逐镜生成' : '批量生成'}
                {project.shots.length > 1 ? ` (${defaultBatchTargets.length}镜)` : ''}
              </span>
            </button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="批量生成选项"
                  className="inline-flex h-9 items-center justify-center border-l border-white/20 dark:border-black/15 pl-2 pr-2.5 transition hover:opacity-85 cursor-pointer"
                >
                  <ChevronDown className="size-3.5" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                <DropdownMenuItem
                  disabled={unrenderedIds.length === 0}
                  onClick={() => void handleBatchRun(unrenderedIds)}
                >
                  <Sparkles className="size-4 text-[var(--studio-accent)]" />
                  仅生成未出片 ({unrenderedIds.length} 镜)
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => void handleBatchRun(defaultBatchTargets)}>
                  <Play className="size-4 fill-current text-foreground" />
                  生成已勾选分镜 ({defaultBatchTargets.length} 镜)
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => void handleBatchRun(project.shots.map((s) => s.id))}
                >
                  <Film className="size-4 text-muted-foreground" />
                  重新生成全部 ({project.shots.length} 镜)
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setAllSelected(true)}>全部分镜勾选</DropdownMenuItem>
                <DropdownMenuItem onClick={() => setAllSelected(false)}>取消全部勾选</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}

        <WindowControls theme={theme} onToggleTheme={onToggleTheme} />
      </div>

      {/* 导出成片设置弹窗 */}
      <ExportMovieDialog open={exportDialogOpen} onOpenChange={setExportDialogOpen} />

      {/* 快捷键弹窗 */}
      <Dialog open={shortcutsOpen} onOpenChange={setShortcutsOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>工作台快捷键</DialogTitle>
            <DialogDescription>在非文字输入焦点下即可触发</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2.5 pt-2 text-sm">
            {[
              { k: 'Space', d: '播放 / 暂停当前镜头成片' },
              { k: '← / →', d: '逐帧后退 / 前进一帧' },
              { k: 'Shift + ← / →', d: '切换上一个 / 下一个分镜' },
              { k: 'Ctrl + Enter', d: '生成当前分镜（单镜生成）' },
              { k: 'Ctrl + S', d: '立即保存项目工程' },
              { k: 'Ctrl + Z / Y', d: '撤销 / 重做工程改动' }
            ].map((row) => (
              <div
                key={row.k}
                className="flex items-center justify-between rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/55 px-3.5 py-2.5"
              >
                <span className="text-foreground">{row.d}</span>
                <kbd className="rounded-lg border border-[var(--studio-border-strong)] bg-[var(--studio-surface)] px-2 py-0.5 font-mono text-xs font-semibold text-foreground">
                  {row.k}
                </kbd>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </header>
  )
}
