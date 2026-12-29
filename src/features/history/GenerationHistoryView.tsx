// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  IconAlertTriangle,
  IconCheck,
  IconChecklist,
  IconChevronLeft,
  IconChevronRight,
  IconClock,
  IconHistory,
  IconInfoCircle,
  IconLoader2,
  IconMovie,
  IconPhoto,
  IconPlayerPlay,
  IconRefresh,
  IconSearch,
  IconTrash,
  IconX
} from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tabs,
  TabsList,
  TabsTrigger
} from '@/components/ui/controls'
import { StudioImage } from '@pixlab-studio/studio'
import { buildMediaUrl, buildThumbUrl, telaApi } from '@/shared/lib/telaBridge'
import { parseStudioRoute, syncStudioUrl } from '@/shared/lib/studioRouter'
import { readLocalJson, writeLocalJson } from '@/shared/lib/studioStorage'
import { useStudioStore } from '@/stores/useStudioStore'
import {
  formatDateTime,
  formatDurationMs,
  GenerationDetailModal,
  statusMeta
} from '@/features/history/GenerationDetailModal'
import type { GenerationHistoryPage, GenerationRecord } from '@/shared/types/director'
import { cn } from '@/lib/utils'

const HISTORY_PREFS_KEY = 'tela-studio:history-prefs:v1'
const PAGE_SIZE_OPTIONS = [12, 24, 36, 48] as const

interface HistoryFilterPrefs {
  mediaFilter: 'all' | 'video' | 'image'
  sourceFilter: string
  statusFilter: 'all' | 'succeeded' | 'failed' | 'cancelled'
  pageSize?: number
}

function buildPaginationSlots(current: number, totalPages: number): Array<number | 'ellipsis'> {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1)
  }
  const slots: Array<number | 'ellipsis'> = [1]
  const start = Math.max(2, current - 1)
  const end = Math.min(totalPages - 1, current + 1)
  if (start > 2) slots.push('ellipsis')
  for (let p = start; p <= end; p++) slots.push(p)
  if (end < totalPages - 1) slots.push('ellipsis')
  slots.push(totalPages)
  return slots
}

export const GenerationHistoryView: React.FC = () => {
  const historyRevision = useStudioStore((s) => s.historyRevision)
  const pushToast = useStudioStore((s) => s.pushToast)

  const initialPrefs = useMemo(
    () =>
      readLocalJson<HistoryFilterPrefs>(HISTORY_PREFS_KEY, {
        mediaFilter: 'all',
        sourceFilter: 'all',
        statusFilter: 'all',
        pageSize: 24
      }),
    []
  )
  const initialRoute = useMemo(() => parseStudioRoute(), [])
  const initialPage =
    initialRoute.viewMode === 'home' &&
    initialRoute.homeSection === 'history' &&
    initialRoute.historyPage
      ? initialRoute.historyPage
      : 1

  const [mediaFilter, setMediaFilter] = useState<'all' | 'video' | 'image'>(
    initialPrefs.mediaFilter
  )
  const [sourceFilter, setSourceFilter] = useState<string>(initialPrefs.sourceFilter)
  const [statusFilter, setStatusFilter] = useState<'all' | 'succeeded' | 'failed' | 'cancelled'>(
    initialPrefs.statusFilter
  )
  const [pageSize, setPageSize] = useState<number>(
    PAGE_SIZE_OPTIONS.includes(initialPrefs.pageSize as (typeof PAGE_SIZE_OPTIONS)[number])
      ? (initialPrefs.pageSize as number)
      : 24
  )
  const [currentPage, setCurrentPage] = useState<number>(initialPage)
  const [search, setSearch] = useState('')
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const filterKeyRef = useRef(
    `${initialPrefs.mediaFilter}|${initialPrefs.sourceFilter}|${initialPrefs.statusFilter}||${initialPrefs.pageSize ?? 24}`
  )

  useEffect(() => {
    writeLocalJson(HISTORY_PREFS_KEY, { mediaFilter, sourceFilter, statusFilter, pageSize })
  }, [mediaFilter, sourceFilter, statusFilter, pageSize])

  useEffect(() => {
    const nextKey = `${mediaFilter}|${sourceFilter}|${statusFilter}|${search.trim()}|${pageSize}`
    if (filterKeyRef.current !== nextKey) {
      filterKeyRef.current = nextKey
      setCurrentPage(1)
    }
  }, [mediaFilter, sourceFilter, statusFilter, search, pageSize])

  useEffect(() => {
    syncStudioUrl(
      {
        viewMode: 'home',
        homeSection: 'history',
        historyPage: currentPage > 1 ? currentPage : undefined
      },
      'replace'
    )
  }, [currentPage])

  const [page, setPage] = useState<GenerationHistoryPage | null>(null)
  const [loading, setLoading] = useState(true)
  const [selected, setSelected] = useState<GenerationRecord | null>(null)
  const [selectionMode, setSelectionMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [deleteFilesToo, setDeleteFilesToo] = useState(true)
  const [batchDeleting, setBatchDeleting] = useState(false)

  const fetchList = useCallback(async () => {
    setLoading(true)
    try {
      const offset = Math.max(0, (currentPage - 1) * pageSize)
      const res = await telaApi.listGenerationHistory({
        mediaKind: mediaFilter,
        source: sourceFilter,
        status: statusFilter,
        search: search.trim() || undefined,
        limit: pageSize,
        offset
      })
      const maxPage = Math.max(1, Math.ceil(res.total / pageSize))
      if (currentPage > maxPage) {
        setCurrentPage(maxPage)
        return
      }
      setPage(res)
      setSelected((cur) => {
        if (!cur) return null
        return res.items.find((x) => x.id === cur.id) ?? cur
      })
    } catch (err) {
      pushToast('error', `加载生成历史失败：${String(err)}`)
    } finally {
      setLoading(false)
    }
  }, [mediaFilter, sourceFilter, statusFilter, search, pageSize, currentPage, pushToast])

  const totalPages = useMemo(
    () => Math.max(1, Math.ceil((page?.total ?? 0) / pageSize)),
    [page?.total, pageSize]
  )

  const goToPage = (next: number) => {
    const clamped = Math.max(1, Math.min(totalPages, next))
    if (clamped === currentPage) return
    setCurrentPage(clamped)
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
  }

  useEffect(() => {
    const t = setTimeout(() => {
      void fetchList()
    }, 120)
    return () => clearTimeout(t)
  }, [fetchList, historyRevision])

  const handleClearFailed = async () => {
    try {
      const count = await telaApi.clearFailedGenerationRecords()
      if (count > 0) {
        await fetchList()
        pushToast('success', `已清理 ${count} 条失败/取消记录`)
      } else {
        pushToast('info', '没有可清理的失败记录')
      }
    } catch (err) {
      pushToast('error', String(err))
    }
  }

  const toggleSelectId = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const pageItemIds = useMemo(() => (page?.items || []).map((r) => r.id), [page?.items])
  const allPageSelected =
    pageItemIds.length > 0 && pageItemIds.every((id) => selectedIds.has(id))
  const isSelecting = selectionMode || selectedIds.size > 0

  const handleToggleSelectPage = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (allPageSelected) {
        pageItemIds.forEach((id) => next.delete(id))
      } else {
        pageItemIds.forEach((id) => next.add(id))
      }
      return next
    })
  }

  const handleExitSelection = () => {
    setSelectionMode(false)
    setSelectedIds(new Set())
  }

  const handleBatchDelete = async () => {
    const ids = Array.from(selectedIds)
    if (ids.length === 0) return
    setBatchDeleting(true)
    try {
      const removed = await telaApi.deleteGenerationRecords(ids, deleteFilesToo)
      setSelectedIds(new Set())
      setSelectionMode(false)
      if (selected && ids.includes(selected.id)) {
        setSelected(null)
      }
      await fetchList()
      pushToast(
        'success',
        deleteFilesToo
          ? `已删除 ${removed} 条历史记录（已清理关联独立产物）`
          : `已删除 ${removed} 条历史记录`
      )
    } catch (err) {
      pushToast('error', `批量删除失败：${String(err)}`)
    } finally {
      setBatchDeleting(false)
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--studio-bg)]">
      {/* 顶部标题与筛选栏 */}
      <div className="flex shrink-0 flex-col gap-3.5 border-b border-[var(--studio-border)] bg-[var(--studio-surface)] px-6 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <h1 className="text-xl font-bold tracking-tight text-foreground">生成历史</h1>
            {page && (
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="secondary" className="font-mono tabular-nums">
                  共 {page.videoCount + page.imageCount} 条
                </Badge>
                <Badge variant="secondary" className="gap-1 font-mono tabular-nums">
                  <IconMovie className="size-3.5" />
                  {page.videoCount}
                </Badge>
                <Badge variant="secondary" className="gap-1 font-mono tabular-nums">
                  <IconPhoto className="size-3.5" />
                  {page.imageCount}
                </Badge>
                {page.failedCount > 0 && (
                  <Badge variant="destructive" className="font-mono tabular-nums">
                    失败 {page.failedCount}
                  </Badge>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            {page && page.total > 0 && (
              <Button
                variant={isSelecting ? 'default' : 'outline'}
                size="sm"
                onClick={() => {
                  if (isSelecting) handleExitSelection()
                  else setSelectionMode(true)
                }}
              >
                <IconChecklist />
                {isSelecting ? '退出多选' : '多选管理'}
              </Button>
            )}
            {page && page.failedCount > 0 && (
              <Button variant="outline" size="sm" onClick={() => void handleClearFailed()}>
                <IconTrash />
                清理失败记录
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void fetchList()}
              disabled={loading}
            >
              {loading ? <IconLoader2 className="animate-spin" /> : <IconRefresh />}
              刷新
            </Button>
          </div>
        </div>

        {isSelecting && (
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[var(--studio-accent)]/35 bg-blue-500/8 px-3.5 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="accent" className="font-mono tabular-nums">
                已选 {selectedIds.size} 项
              </Badge>
              <Button
                variant="secondary"
                size="xs"
                disabled={pageItemIds.length === 0}
                onClick={handleToggleSelectPage}
              >
                {allPageSelected ? '取消全选本页' : `全选本页 (${pageItemIds.length})`}
              </Button>
              {selectedIds.size > 0 && (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => setSelectedIds(new Set())}
                >
                  清空已选
                </Button>
              )}
              <label className="ml-1 inline-flex cursor-pointer select-none items-center gap-1.5 text-muted-foreground hover:text-foreground">
                <input
                  type="checkbox"
                  checked={deleteFilesToo}
                  onChange={(e) => setDeleteFilesToo(e.target.checked)}
                  className="size-3.5 accent-[var(--studio-accent)] cursor-pointer"
                />
                <span>同时删除独立输出文件</span>
              </label>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="destructive"
                size="xs"
                disabled={selectedIds.size === 0 || batchDeleting}
                onClick={() => void handleBatchDelete()}
              >
                {batchDeleting ? <IconLoader2 className="animate-spin" /> : <IconTrash />}
                删除选中 ({selectedIds.size})
              </Button>
              <Button variant="ghost" size="xs" onClick={handleExitSelection}>
                取消
              </Button>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2.5">
          <Tabs
            value={mediaFilter}
            onValueChange={(v) => setMediaFilter(v as 'all' | 'video' | 'image')}
          >
            <TabsList>
              <TabsTrigger value="all">全部媒介</TabsTrigger>
              <TabsTrigger value="video" className="gap-1.5">
                <IconMovie className="size-4" />
                视频
              </TabsTrigger>
              <TabsTrigger value="image" className="gap-1.5">
                <IconPhoto className="size-4" />
                图片
              </TabsTrigger>
            </TabsList>
          </Tabs>

          <Select value={sourceFilter} onValueChange={setSourceFilter}>
            <SelectTrigger className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="all">全部来源</SelectItem>
                <SelectItem value="quick_lab">快速创作</SelectItem>
                <SelectItem value="cloud">云端取回</SelectItem>
                <SelectItem value="studio_media">配音与 MV</SelectItem>
                <SelectItem value="director">导演台项目</SelectItem>
                <SelectItem value="director_shot">导演台分镜</SelectItem>
                <SelectItem value="director_workshop">项目工作坊</SelectItem>
                <SelectItem value="director_export">影片导出</SelectItem>
                <SelectItem value="mcp">MCP 触发</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>

          <Select
            value={statusFilter}
            onValueChange={(v) =>
              setStatusFilter(v as 'all' | 'succeeded' | 'failed' | 'cancelled')
            }
          >
            <SelectTrigger className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="all">全部状态</SelectItem>
                <SelectItem value="succeeded">生成成功</SelectItem>
                <SelectItem value="failed">生成失败</SelectItem>
                <SelectItem value="cancelled">已取消</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>

          <div className="relative min-w-[220px] max-w-sm flex-1">
            <IconSearch className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索提示词、项目名或模型…"
              className="pl-9 pr-8"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer text-muted-foreground hover:text-foreground"
              >
                <IconX className="size-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 历史卡片网格 */}
      <div ref={scrollContainerRef} className="min-h-0 flex-1 overflow-y-auto p-6">
        {loading && !page ? (
          <div className="flex h-64 items-center justify-center gap-2.5 text-muted-foreground">
            <IconLoader2 className="size-5 animate-spin text-[var(--studio-accent)]" />
            <span className="text-sm">正在加载生成历史…</span>
          </div>
        ) : !page || page.items.length === 0 ? (
          <div className="flex h-72 flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-[var(--studio-border-strong)] bg-[var(--studio-surface)]/50 px-6 text-center">
            <div className="flex size-12 items-center justify-center rounded-2xl bg-[var(--studio-surface-2)] text-muted-foreground">
              <IconHistory className="size-6" />
            </div>
            <div className="text-base font-semibold text-foreground">暂无匹配的生成记录</div>
            <div className="text-sm text-muted-foreground">
              在「快速创作」、导演台项目或 MCP 触发的每一张图片与每一段视频都会自动记录在这里
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(265px,1fr))] gap-4">
            {page.items.map((rec) => {
              const sm = statusMeta(rec.status)
              const thumbUrl =
                rec.status === 'succeeded'
                  ? buildThumbUrl(rec.outputRelPath, rec.thumbRelPath, 480)
                  : ''
              const origImageUrl =
                rec.status === 'succeeded' && rec.mediaKind === 'image'
                  ? buildMediaUrl(rec.outputRelPath)
                  : ''

              const isChecked = selectedIds.has(rec.id)

              return (
                <div
                  key={rec.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    if (isSelecting) toggleSelectId(rec.id)
                    else setSelected(rec)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      if (isSelecting) toggleSelectId(rec.id)
                      else setSelected(rec)
                    }
                  }}
                  className={cn(
                    'group relative flex cursor-pointer flex-col overflow-hidden rounded-2xl border bg-[var(--studio-surface)] text-left transition hover:shadow-md',
                    isChecked
                      ? 'border-[var(--studio-accent)] ring-2 ring-[var(--studio-accent)]/35'
                      : 'border-[var(--studio-border)] hover:border-[var(--studio-accent)]/60'
                  )}
                >
                  <div className="relative aspect-[16/10] w-full overflow-hidden bg-[var(--studio-surface-2)]">
                    {rec.status === 'succeeded' && thumbUrl ? (
                      <StudioImage
                        src={thumbUrl}
                        fallbackSrc={origImageUrl || null}
                        fallbackLabel={rec.mediaKind === 'video' ? '封面加载失败' : '缩略图加载失败'}
                        alt={rec.prompt || rec.taskLabel}
                        loading="lazy"
                        decoding="async"
                        draggable={false}
                        className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                      />
                    ) : (
                      <div className="flex size-full flex-col items-center justify-center gap-2 p-4 text-center text-muted-foreground">
                        {rec.status === 'failed' ? (
                          <IconAlertTriangle className="size-7 text-rose-500" />
                        ) : rec.mediaKind === 'image' ? (
                          <IconPhoto className="size-7 opacity-60" />
                        ) : (
                          <IconMovie className="size-7 opacity-60" />
                        )}
                        <span className="line-clamp-2 text-xs">
                          {rec.error || (rec.status === 'cancelled' ? '任务已停止' : '无预览图')}
                        </span>
                      </div>
                    )}

                    <div className="absolute left-2.5 top-2.5 flex items-center gap-1.5">
                      <button
                        type="button"
                        aria-label={isChecked ? '取消选中' : '选中此记录'}
                        title={isChecked ? '取消选中' : '选中用于批量删除'}
                        onClick={(e) => {
                          e.stopPropagation()
                          setSelectionMode(true)
                          toggleSelectId(rec.id)
                        }}
                        className={cn(
                          'flex size-6 items-center justify-center rounded-md border transition cursor-pointer backdrop-blur-xs',
                          isChecked
                            ? 'border-[var(--studio-accent)] bg-[var(--studio-accent)] text-white opacity-100 shadow-xs'
                            : isSelecting
                              ? 'border-white/75 bg-black/55 text-transparent opacity-100 hover:border-white'
                              : 'border-white/70 bg-black/55 text-transparent opacity-0 group-hover:opacity-100 hover:border-white'
                        )}
                      >
                        <IconCheck className="size-3.5 stroke-[2.6]" />
                      </button>
                      <span className="inline-flex items-center gap-1 rounded-md bg-black/70 px-2 py-0.5 text-[11px] font-semibold text-white backdrop-blur-xs">
                        {rec.mediaKind === 'video' ? (
                          <IconMovie className="size-3" />
                        ) : (
                          <IconPhoto className="size-3" />
                        )}
                        {rec.taskLabel}
                      </span>
                    </div>

                    <div className="absolute right-2.5 top-2.5 flex items-center gap-1.5">
                      {isSelecting && (
                        <button
                          type="button"
                          title="查看生成详情"
                          onClick={(e) => {
                            e.stopPropagation()
                            setSelected(rec)
                          }}
                          className="inline-flex items-center gap-0.5 rounded-md bg-black/75 px-1.5 py-0.5 text-[11px] font-medium text-white backdrop-blur-xs transition hover:bg-[var(--studio-accent)] cursor-pointer"
                        >
                          <IconInfoCircle className="size-3" />
                          详情
                        </button>
                      )}
                      {rec.status !== 'succeeded' ? (
                        <Badge variant={sm.variant}>{sm.label}</Badge>
                      ) : rec.durationMs > 0 ? (
                        <span className="inline-flex items-center gap-1 rounded-md bg-black/70 px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-white backdrop-blur-xs">
                          <IconClock className="size-3" />
                          {formatDurationMs(rec.durationMs)}
                        </span>
                      ) : null}
                    </div>

                    {rec.mediaKind === 'video' && rec.status === 'succeeded' && !isSelecting && (
                      <div className="pointer-events-none absolute inset-0 flex items-center justify-center opacity-0 transition-opacity group-hover:opacity-100">
                        <div className="flex size-11 items-center justify-center rounded-full bg-black/65 text-white backdrop-blur-xs">
                          <IconPlayerPlay className="size-5 translate-x-0.5" />
                        </div>
                      </div>
                    )}

                    {rec.width && rec.height && (
                      <span className="absolute bottom-2 right-2 rounded bg-black/65 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-white/90">
                        {rec.width}×{rec.height}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-1 flex-col justify-between gap-2.5 p-3.5">
                    <div className="line-clamp-2 text-[13.5px] font-medium leading-snug text-foreground">
                      {rec.prompt || '（无提示词描述）'}
                    </div>

                    <div className="flex flex-col gap-1.5 pt-1 text-xs text-muted-foreground">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-foreground/80">
                          {rec.projectTitle
                            ? `${rec.sourceLabel} · ${rec.projectTitle}`
                            : rec.sourceLabel}
                        </span>
                        {rec.model && (
                          <span className="max-w-[130px] truncate font-mono text-[11px] opacity-80">
                            {rec.model.replace(/\.safetensors$/i, '')}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
                        <span>{formatDateTime(rec.submittedAt)}</span>
                        <span>耗时 {formatDurationMs(rec.durationMs)}</span>
                      </div>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* 底部分页栏 */}
      {page && page.total > 0 && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-[var(--studio-border)] bg-[var(--studio-surface)] px-6 py-2.5 text-xs">
          <div className="flex items-center gap-3 tabular-nums text-muted-foreground">
            <span>
              第{' '}
              <strong className="font-semibold text-foreground">
                {(currentPage - 1) * pageSize + 1}–{Math.min(currentPage * pageSize, page.total)}
              </strong>{' '}
              条 / 共 <strong className="font-semibold text-foreground">{page.total}</strong> 条
            </span>
            <Select
              value={String(pageSize)}
              onValueChange={(v) => {
                const nextSize = Number(v)
                if (Number.isInteger(nextSize) && nextSize > 0) setPageSize(nextSize)
              }}
            >
              <SelectTrigger className="h-7.5 w-[92px] text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {PAGE_SIZE_OPTIONS.map((sz) => (
                    <SelectItem key={sz} value={String(sz)}>
                      {sz} 条/页
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>

          {totalPages > 1 && (
            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                size="xs"
                disabled={currentPage <= 1 || loading}
                onClick={() => goToPage(currentPage - 1)}
                className="h-7.5 px-2"
              >
                <IconChevronLeft className="size-3.5" />
                上一页
              </Button>

              {buildPaginationSlots(currentPage, totalPages).map((slot, idx) =>
                slot === 'ellipsis' ? (
                  <span key={`el-${idx}`} className="select-none px-1.5 text-muted-foreground">
                    …
                  </span>
                ) : (
                  <button
                    key={slot}
                    type="button"
                    disabled={loading}
                    onClick={() => goToPage(slot)}
                    className={cn(
                      'flex h-7.5 min-w-7.5 cursor-pointer items-center justify-center rounded-lg px-2 font-mono text-xs font-semibold tabular-nums transition disabled:opacity-50',
                      slot === currentPage
                        ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)] shadow-xs'
                        : 'text-muted-foreground hover:bg-[var(--studio-surface-2)] hover:text-foreground'
                    )}
                  >
                    {slot}
                  </button>
                )
              )}

              <Button
                variant="outline"
                size="xs"
                disabled={currentPage >= totalPages || loading}
                onClick={() => goToPage(currentPage + 1)}
                className="h-7.5 px-2"
              >
                下一页
                <IconChevronRight className="size-3.5" />
              </Button>
            </div>
          )}
        </div>
      )}

      {/* 共享生成参数详情弹窗 */}
      <GenerationDetailModal
        record={selected}
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        onDeleted={() => void fetchList()}
      />
    </div>
  )
}
