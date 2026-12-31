import React, { useEffect, useMemo, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Clock,
  Copy,
  Film,
  FolderArchive,
  FolderOpen,
  LayoutGrid,
  List,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  Search,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
  X
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/controls'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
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
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { buildMediaUrl, buildThumbUrl, isTauriRuntime, telaApi } from '@/shared/lib/telaBridge'
import { StudioImage } from '@pixlab-studio/studio'
import { formatRelativeTime, PROJECT_TEMPLATES } from '@/shared/lib/directorHelpers'
import { useStudioStore } from '@/stores/useStudioStore'
import type { DirectorProjectSummary } from '@/shared/types/director'
import { cn } from '@/lib/utils'

interface Props {
  onOpenCreateDialog: (template?: string) => void
}

type SortKey = 'updated' | 'created' | 'title'
type LayoutMode = 'grid' | 'list'

const TEMPLATE_META: Record<
  string,
  { icon: React.ReactNode; ratio: string; accent: string }
> = {
  comic_r2v: {
    icon: <Sparkles className="size-5" />,
    ratio: '16:9',
    accent: 'text-blue-600 dark:text-blue-400 bg-blue-500/12'
  },
  cinema_fl2v: {
    icon: <Film className="size-5" />,
    ratio: '16:9',
    accent: 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/12'
  },
  vertical_short: {
    icon: <Smartphone className="size-5" />,
    ratio: '9:16',
    accent: 'text-amber-600 dark:text-amber-400 bg-amber-500/12'
  },
  blank: {
    icon: <Clapperboard className="size-5" />,
    ratio: '自由',
    accent: 'text-foreground bg-[var(--studio-surface-3)]'
  }
}

export const ProjectsHomeView: React.FC<Props> = ({ onOpenCreateDialog }) => {
  const projects = useStudioStore((s) => s.projects)
  const openProject = useStudioStore((s) => s.openProject)
  const renameProject = useStudioStore((s) => s.renameProject)
  const duplicateProject = useStudioStore((s) => s.duplicateProject)
  const deleteProject = useStudioStore((s) => s.deleteProject)
  const importProjectPackAndOpen = useStudioStore((s) => s.importProjectPackAndOpen)
  const pushToast = useStudioStore((s) => s.pushToast)

  const [query, setQuery] = useState('')
  const [sortBy, setSortBy] = useState<SortKey>('updated')
  const [layout, setLayout] = useState<LayoutMode>('grid')
  const [pageIdx, setPageIdx] = useState(1)
  const PROJECTS_PAGE_SIZE = 24

  const [renameTarget, setRenameTarget] = useState<DirectorProjectSummary | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [exportingPackId, setExportingPackId] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<DirectorProjectSummary | null>(null)
  const [deleting, setDeleting] = useState(false)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = q
      ? projects.filter(
          (p) =>
            p.title.toLowerCase().includes(q) ||
            p.aspectRatio.toLowerCase().includes(q)
        )
      : [...projects]

    list.sort((a, b) => {
      if (sortBy === 'created') return b.createdAt - a.createdAt
      if (sortBy === 'title') return a.title.localeCompare(b.title, 'zh-CN')
      return b.updatedAt - a.updatedAt
    })
    return list
  }, [projects, query, sortBy])

  const totalProjectPages = Math.max(1, Math.ceil(filtered.length / PROJECTS_PAGE_SIZE))

  useEffect(() => {
    setPageIdx(1)
  }, [query, sortBy])

  useEffect(() => {
    if (pageIdx > totalProjectPages) setPageIdx(totalProjectPages)
  }, [pageIdx, totalProjectPages])

  const pagedProjects = useMemo(
    () => filtered.slice((pageIdx - 1) * PROJECTS_PAGE_SIZE, pageIdx * PROJECTS_PAGE_SIZE),
    [filtered, pageIdx]
  )

  const handleExportPack = async (p: DirectorProjectSummary) => {
    if (exportingPackId) {
      pushToast('info', '正在打包其他工程，请稍候…')
      return
    }
    const targetPath = await telaApi.pickExportPackPath(p.title || 'project')
    if (!targetPath) return
    setExportingPackId(p.id)
    pushToast('info', `正在打包工程「${p.title}」，请稍候…`)
    try {
      await telaApi.exportProjectPack(p.id, targetPath)
      pushToast('success', `已备份工程包「${p.title}」`)
    } catch (err) {
      pushToast('error', String(err))
    } finally {
      setExportingPackId(null)
    }
  }

  const handleOpenFolder = async (p: DirectorProjectSummary) => {
    try {
      await telaApi.openProjectFolder(p.id)
    } catch (err) {
      pushToast('error', String(err))
    }
  }

  const startRename = (p: DirectorProjectSummary) => {
    setRenameTarget(p)
    setRenameValue(p.title)
  }

  const confirmRename = async () => {
    if (renaming || !renameTarget || !renameValue.trim()) return
    setRenaming(true)
    try {
      const ok = await renameProject(renameTarget.id, renameValue.trim())
      if (ok) setRenameTarget(null)
    } finally {
      setRenaming(false)
    }
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      await deleteProject(deleteTarget.id)
      setDeleteTarget(null)
    } finally {
      setDeleting(false)
    }
  }

  const renderMenuItems = (p: DirectorProjectSummary, isContext: boolean) => {
    const Item = isContext ? ContextMenuItem : DropdownMenuItem
    const Sep = isContext ? ContextMenuSeparator : DropdownMenuSeparator
    return (
      <>
        <Item onClick={() => void openProject(p.id)}>
          <Play className="text-[var(--studio-accent)]" />
          进入项目创作
        </Item>
        <Item onClick={() => startRename(p)}>
          <Pencil className="text-muted-foreground" />
          重命名项目
        </Item>
        <Item onClick={() => void duplicateProject(p.id)}>
          <Copy className="text-muted-foreground" />
          创建项目副本
        </Item>
        <Sep />
        <Item onClick={() => void handleExportPack(p)}>
          <FolderArchive className="text-muted-foreground" />
          备份为工程包 (.zip)
        </Item>
        {isTauriRuntime() && (
          <Item onClick={() => void handleOpenFolder(p)}>
            <FolderOpen className="text-muted-foreground" />
            打开所在文件夹
          </Item>
        )}
        <Sep />
        <Item variant="destructive" onClick={() => setDeleteTarget(p)}>
          <Trash2 />
          删除项目
        </Item>
      </>
    )
  }

  return (
    <div className="studio-stage-bg flex-1 min-w-0 h-full overflow-y-auto px-8 py-7">
      <div className="mx-auto max-w-[1440px] flex flex-col gap-8">
        {/* 顶部快速模板区 */}
        <section className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-foreground">开始新创作</h1>
              <p className="mt-1 text-sm text-muted-foreground">
                选择起点模板快速建项，或点选下方历史项目继续剪辑与生成
              </p>
            </div>
            <div className="flex items-center gap-2.5">
              <Button variant="secondary" size="default" onClick={() => void importProjectPackAndOpen()}>
                <Upload />
                导入工程包
              </Button>
              <Button size="default" onClick={() => onOpenCreateDialog()}>
                <Plus />
                新建项目
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
            {PROJECT_TEMPLATES.map((tpl) => {
              const meta = TEMPLATE_META[tpl.key] || TEMPLATE_META.blank
              return (
                <button
                  key={tpl.key}
                  type="button"
                  onClick={() => onOpenCreateDialog(tpl.key)}
                  className="group flex items-start gap-3.5 rounded-2xl border border-[var(--studio-border)] bg-[var(--studio-surface)] p-4 text-left transition-all hover:border-[var(--studio-accent)] hover:shadow-md cursor-pointer"
                >
                  <div
                    className={cn(
                      'flex size-11 shrink-0 items-center justify-center rounded-xl transition-transform group-hover:scale-105',
                      meta.accent
                    )}
                  >
                    {meta.icon}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[15px] font-semibold text-foreground">{tpl.label}</span>
                      <Badge variant="secondary" className="font-mono text-xs shrink-0">
                        {meta.ratio}
                      </Badge>
                    </div>
                    <p className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-muted-foreground">
                      {tpl.desc}
                    </p>
                  </div>
                </button>
              )
            })}
          </div>
        </section>

        {/* 历史项目列表区 */}
        <section className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <h2 className="text-lg font-bold tracking-tight text-foreground">全部项目</h2>
              <Badge variant="secondary" className="tabular-nums">
                {projects.length}
              </Badge>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {/* 搜索框 */}
              <div className="relative w-64">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索项目名称…"
                  className="pl-9 pr-8 h-9.5 rounded-full"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </div>

              {/* 排序 */}
              <Select value={sortBy} onValueChange={(v) => setSortBy(v as SortKey)}>
                <SelectTrigger className="w-36 h-9.5 rounded-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="updated">最近修改</SelectItem>
                    <SelectItem value="created">创建时间</SelectItem>
                    <SelectItem value="title">按名称排序</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>

              {/* 网格 / 列表切换 */}
              <div className="inline-flex items-center rounded-full border border-[var(--studio-border)] bg-[var(--studio-surface)] p-1">
                <button
                  type="button"
                  onClick={() => setLayout('grid')}
                  title="卡片视图"
                  className={cn(
                    'flex size-7.5 items-center justify-center rounded-full transition cursor-pointer',
                    layout === 'grid'
                      ? 'bg-[var(--studio-surface-2)] text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  <LayoutGrid className="size-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setLayout('list')}
                  title="列表视图"
                  className={cn(
                    'flex size-7.5 items-center justify-center rounded-full transition cursor-pointer',
                    layout === 'list'
                      ? 'bg-[var(--studio-surface-2)] text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  <List className="size-4" />
                </button>
              </div>
            </div>
          </div>

          {filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-4 rounded-2xl border border-dashed border-[var(--studio-border-strong)] bg-[var(--studio-surface)]/70 py-20 text-center">
              <div className="flex size-16 items-center justify-center rounded-2xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)] text-muted-foreground">
                <Clapperboard className="size-8" />
              </div>
              <div className="flex flex-col gap-1">
                <div className="text-base font-semibold text-foreground">
                  {query ? '没有找到匹配的项目' : '还没有任何影片项目'}
                </div>
                <div className="text-sm text-muted-foreground">
                  {query ? '尝试更换关键词，或清空搜索查看全部项目' : '新建一个影片工程，或导入已有的导演工程包'}
                </div>
              </div>
              <div className="flex items-center gap-2.5 pt-1">
                {query ? (
                  <Button variant="secondary" onClick={() => setQuery('')}>
                    清空搜索
                  </Button>
                ) : (
                  <>
                    <Button size="lg" onClick={() => onOpenCreateDialog()}>
                      <Plus />
                      新建第一个项目
                    </Button>
                    <Button variant="secondary" size="lg" onClick={() => void importProjectPackAndOpen()}>
                      <Upload />
                      导入工程包
                    </Button>
                  </>
                )}
              </div>
            </div>
          ) : layout === 'grid' ? (
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {pagedProjects.map((p) => {
                const coverThumbUrl = p.coverRelPath ? buildThumbUrl(p.coverRelPath, null, 640) : ''
                const coverOrigUrl = p.coverRelPath ? buildMediaUrl(p.coverRelPath) : ''
                const allRendered = p.shotCount > 0 && p.renderedShotCount >= p.shotCount
                return (
                  <ContextMenu key={p.id}>
                    <ContextMenuTrigger asChild>
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => void openProject(p.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            void openProject(p.id)
                          }
                        }}
                        className="group flex cursor-pointer flex-col overflow-hidden rounded-2xl border border-[var(--studio-border)] bg-[var(--studio-surface)] shadow-xs transition-all duration-200 hover:-translate-y-0.5 hover:border-[var(--studio-accent)]/70 hover:shadow-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--studio-accent)]/60"
                      >
                        {/* 16:9 封面舞台 */}
                        <div className="relative aspect-video w-full overflow-hidden bg-[#141518]">
                          {coverThumbUrl ? (
                            <StudioImage
                              src={coverThumbUrl}
                              fallbackSrc={coverOrigUrl}
                              fallbackLabel="封面加载失败"
                              alt={p.title}
                              loading="lazy"
                              decoding="async"
                              draggable={false}
                              className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
                            />
                          ) : (
                            <div className="flex size-full flex-col items-center justify-center gap-2 bg-gradient-to-br from-[#191d28] to-[#0f1219] text-white/35">
                              <Film className="size-10 stroke-[1.5]" />
                              <span className="text-xs font-medium text-white/45">暂无预览画面</span>
                            </div>
                          )}

                          {/* 顶部信息胶囊 */}
                          <div className="absolute left-3 top-3 flex items-center gap-1.5">
                            <span className="rounded-md bg-black/75 px-2 py-0.5 font-mono text-xs font-semibold text-white backdrop-blur-xs">
                              {p.aspectRatio}
                            </span>
                            <span className="inline-flex items-center gap-1.5 rounded-md bg-black/75 px-2 py-0.5 text-xs font-medium text-white/95 backdrop-blur-xs tabular-nums">
                              <span
                                className={cn(
                                  'size-1.5 rounded-full',
                                  allRendered
                                    ? 'bg-emerald-400'
                                    : p.renderedShotCount > 0
                                      ? 'bg-blue-400'
                                      : 'bg-slate-400'
                                )}
                              />
                              {p.renderedShotCount > 0
                                ? `${p.renderedShotCount}/${p.shotCount} 镜已出片`
                                : '草稿'}
                            </span>
                          </div>

                          {/* 右上角更多菜单按钮 */}
                          <div
                            onClick={(e) => e.stopPropagation()}
                            onKeyDown={(e) => e.stopPropagation()}
                            className="absolute right-2.5 top-2.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100"
                          >
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <button
                                  type="button"
                                  aria-label="项目操作"
                                  className="flex size-8 items-center justify-center rounded-full bg-black/75 text-white backdrop-blur-xs transition hover:bg-black cursor-pointer"
                                >
                                  <MoreHorizontal className="size-4.5" />
                                </button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                {renderMenuItems(p, false)}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>

                          {/* 悬停进入提示 */}
                          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/0 transition-colors group-hover:bg-black/25">
                            <span className="inline-flex translate-y-1 items-center gap-1.5 rounded-full bg-white/95 px-4 py-1.5 text-[13px] font-semibold text-[#111318] opacity-0 shadow-lg transition-all group-hover:translate-y-0 group-hover:opacity-100">
                              <Play className="size-3.5 fill-current" />
                              进入项目
                            </span>
                          </div>
                        </div>

                        {/* 卡片底栏信息 */}
                        <div className="flex flex-col gap-1.5 p-4">
                          <div className="truncate text-[15px] font-semibold text-foreground">
                            {p.title}
                          </div>
                          <div className="flex items-center justify-between gap-2 text-[13px] text-muted-foreground tabular-nums">
                            <span>
                              {p.shotCount} 个分镜 · {p.totalDurationSec.toFixed(1)}s
                            </span>
                            <span className="inline-flex items-center gap-1 text-xs">
                              <Clock className="size-3.5 opacity-70" />
                              {formatRelativeTime(p.updatedAt)}
                            </span>
                          </div>
                        </div>
                      </div>
                    </ContextMenuTrigger>

                    <ContextMenuContent>
                      <ContextMenuLabel>{p.title}</ContextMenuLabel>
                      {renderMenuItems(p, true)}
                    </ContextMenuContent>
                  </ContextMenu>
                )
              })}
            </div>
          ) : (
            <div className="flex flex-col gap-2.5">
              {pagedProjects.map((p) => {
                const coverThumbUrl = p.coverRelPath ? buildThumbUrl(p.coverRelPath, null, 320) : ''
                const coverOrigUrl = p.coverRelPath ? buildMediaUrl(p.coverRelPath) : ''
                return (
                  <ContextMenu key={p.id}>
                    <ContextMenuTrigger asChild>
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => void openProject(p.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            void openProject(p.id)
                          }
                        }}
                        className="group flex cursor-pointer items-center justify-between gap-4 rounded-2xl border border-[var(--studio-border)] bg-[var(--studio-surface)] p-3 transition hover:border-[var(--studio-accent)]/70 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--studio-accent)]/60"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-4">
                          <div className="relative aspect-video w-32 shrink-0 overflow-hidden rounded-xl bg-[#141518]">
                            {coverThumbUrl ? (
                              <StudioImage
                                src={coverThumbUrl}
                                fallbackSrc={coverOrigUrl}
                                compact
                                loading="lazy"
                                decoding="async"
                                draggable={false}
                                alt={p.title}
                                className="size-full object-cover"
                              />
                            ) : (
                              <div className="flex size-full items-center justify-center text-white/35">
                                <Film className="size-6" />
                              </div>
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[15px] font-semibold text-foreground">{p.title}</div>
                            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground tabular-nums">
                              <Badge variant="secondary" className="font-mono">
                                {p.aspectRatio}
                              </Badge>
                              <span>{p.shotCount} 个分镜</span>
                              <span>·</span>
                              <span>已出片 {p.renderedShotCount} 镜</span>
                              <span>·</span>
                              <span>总长 {p.totalDurationSec.toFixed(1)}s</span>
                            </div>
                          </div>
                        </div>

                        <div
                          className="flex shrink-0 items-center gap-3"
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => e.stopPropagation()}
                        >
                          <span className="hidden md:inline text-[13px] text-muted-foreground tabular-nums">
                            {formatRelativeTime(p.updatedAt)}
                          </span>
                          <Button variant="secondary" size="sm" onClick={() => void openProject(p.id)}>
                            <Play className="fill-current" />
                            打开
                          </Button>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button variant="ghost" size="icon-sm">
                                <MoreHorizontal />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              {renderMenuItems(p, false)}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </div>
                    </ContextMenuTrigger>
                    <ContextMenuContent>
                      <ContextMenuLabel>{p.title}</ContextMenuLabel>
                      {renderMenuItems(p, true)}
                    </ContextMenuContent>
                  </ContextMenu>
                )
              })}
            </div>
          )}

          {totalProjectPages > 1 && (
            <div className="flex items-center justify-between gap-3 pt-2 text-xs text-muted-foreground tabular-nums">
              <span>
                第 {(pageIdx - 1) * PROJECTS_PAGE_SIZE + 1}–
                {Math.min(pageIdx * PROJECTS_PAGE_SIZE, filtered.length)} 个 / 共 {filtered.length} 个项目
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  variant="outline"
                  size="xs"
                  disabled={pageIdx <= 1}
                  onClick={() => setPageIdx((n) => Math.max(1, n - 1))}
                >
                  <ChevronLeft className="size-3.5" />
                  上一页
                </Button>
                <span className="px-2 font-mono font-semibold text-foreground">
                  {pageIdx} / {totalProjectPages}
                </span>
                <Button
                  variant="outline"
                  size="xs"
                  disabled={pageIdx >= totalProjectPages}
                  onClick={() => setPageIdx((n) => Math.min(totalProjectPages, n + 1))}
                >
                  下一页
                  <ChevronRight className="size-3.5" />
                </Button>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* 重命名 Dialog */}
      <Dialog
        open={Boolean(renameTarget)}
        onOpenChange={(v) => {
          if (!v && !renaming) setRenameTarget(null)
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>重命名项目</DialogTitle>
            <DialogDescription>输入新的项目名称，立即生效</DialogDescription>
          </DialogHeader>
          <Input
            autoFocus
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void confirmRename()
              }
            }}
            placeholder="输入项目名称"
          />
          <DialogFooter>
            <Button variant="secondary" disabled={renaming} onClick={() => setRenameTarget(null)}>
              取消
            </Button>
            <Button
              disabled={renaming || !renameValue.trim()}
              onClick={() => void confirmRename()}
            >
              {renaming ? '保存中…' : '保存名称'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 删除确认 Dialog */}
      <Dialog open={Boolean(deleteTarget)} onOpenChange={(v) => !v && setDeleteTarget(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>确认删除该项目？</DialogTitle>
            <DialogDescription>
              将永久删除「{deleteTarget?.title}」及其关联的素材、蒙版与全部生成视频文件，此操作不可撤销。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setDeleteTarget(null)}>
              取消
            </Button>
            <Button variant="destructive" disabled={deleting} onClick={() => void confirmDelete()}>
              {deleting ? '删除中…' : '永久删除'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
