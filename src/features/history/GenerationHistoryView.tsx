import { queueFiles } from '@/shared/lib/queueFiles'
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
  IconStar,
  IconTrash,
  IconX
} from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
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
import { parseStudioRoute, subscribeStudioRoute, syncStudioUrl } from '@/shared/lib/studioRouter'
import { readLocalJson, writeLocalJson } from '@/shared/lib/studioStorage'
import { useStudioStore } from '@/stores/useStudioStore'
import {
  formatDateTime,
  formatDurationMs,
  GenerationDetailModal,
  historyMarkKey,
  updateHistoryMark,
  useHistoryMarks,
  statusMeta
} from '@/features/history/GenerationDetailModal'
import type { GenerationHistoryPage, GenerationHistoryQuery, GenerationRecord } from '@/shared/types/director'
import { cn } from '@/lib/utils'

const HISTORY_PREFS_KEY = 'tela-studio:history-prefs:v1'
const PAGE_SIZE_OPTIONS = [12, 24, 36, 48] as const
const VALID_MEDIA_FILTERS = new Set(['all', 'video', 'image'])
const VALID_SOURCE_FILTERS = new Set([
  'all',
  'quick_lab',
  'studio_media',
  'cloud',
  'director',
  'director_shot',
  'director_workshop',
  'director_export',
  'mcp'
])
const VALID_STATUS_FILTERS = new Set(['all', 'succeeded', 'failed', 'cancelled'])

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

// Apply browser-local favorites and labels across the whole server-side result,
// then paginate matches. No labels, file contents or new media are sent upstream.
export async function markedHistoryPage(
  query: GenerationHistoryQuery,
  wanted: ReadonlySet<string>,
  stale: () => boolean
): Promise<GenerationHistoryPage | null> {
  const result: GenerationHistoryPage = { items: [], total: 0, videoCount: 0, imageCount: 0, succeededCount: 0, failedCount: 0 }
  const seen = new Set<string>()
  const start = query.offset ?? 0
  let offset = 0
  if (!wanted.size) return result
  do {
    const part = await telaApi.listGenerationHistory({ ...query, offset, limit: 500 })
    if (stale()) return null
    for (const rec of part.items) {
      if (!wanted.has(historyMarkKey(rec)) || seen.has(rec.id)) continue
      seen.add(rec.id)
      if (rec.mediaKind === 'video') result.videoCount++
      else result.imageCount++
      if (rec.status === 'succeeded') result.succeededCount++
      if (rec.status === 'failed') result.failedCount++
      if (result.total >= start && result.items.length < (query.limit ?? 24)) result.items.push(rec)
      result.total++
    }
    offset += part.items.length
    if (!part.items.length || offset >= part.total) break
  } while (!stale())
  return result
}

export const GenerationHistoryView: React.FC = () => {
  const historyRevision = useStudioStore((s) => s.historyRevision)
  const pushToast = useStudioStore((s) => s.pushToast)

  const initialPrefs = useMemo(() => {
    const raw = readLocalJson<Partial<HistoryFilterPrefs>>(HISTORY_PREFS_KEY, {})
    return {
      mediaFilter:
        typeof raw.mediaFilter === 'string' && VALID_MEDIA_FILTERS.has(raw.mediaFilter)
          ? (raw.mediaFilter as HistoryFilterPrefs['mediaFilter'])
          : 'all',
      sourceFilter:
        typeof raw.sourceFilter === 'string' && VALID_SOURCE_FILTERS.has(raw.sourceFilter)
          ? raw.sourceFilter
          : 'all',
      statusFilter:
        typeof raw.statusFilter === 'string' && VALID_STATUS_FILTERS.has(raw.statusFilter)
          ? (raw.statusFilter as HistoryFilterPrefs['statusFilter'])
          : 'all',
      pageSize: PAGE_SIZE_OPTIONS.includes(raw.pageSize as (typeof PAGE_SIZE_OPTIONS)[number])
        ? (raw.pageSize as number)
        : 24
    }
  }, [])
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
  const [pageSize, setPageSize] = useState<number>(initialPrefs.pageSize)
  const [currentPage, setCurrentPage] = useState<number>(initialPage)
  const [search, setSearch] = useState('')
  const marks = useHistoryMarks()
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const [tagFilter, setTagFilter] = useState('')
  const tags = useMemo(() => {
    const labels = new Set([...marks.values()].flatMap(m => m.tags))
    if (tagFilter) labels.add(tagFilter)
    return [...labels].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  }, [marks, tagFilter])
  const wanted = useMemo(() => {
    if (!favoritesOnly && !tagFilter) return null
    return new Set([...marks]
      .filter(([, m]) => (!favoritesOnly || m.favorite) && (!tagFilter || m.tags.includes(tagFilter)))
      .map(([key]) => key))
  }, [favoritesOnly, tagFilter, marks])
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const fetchSeqRef = useRef(0)
  const filterKeyRef = useRef(
    `${initialPrefs.mediaFilter}|${initialPrefs.sourceFilter}|${initialPrefs.statusFilter}||${initialPrefs.pageSize}|false|`
  )

  useEffect(() => {
    writeLocalJson(HISTORY_PREFS_KEY, { mediaFilter, sourceFilter, statusFilter, pageSize })
  }, [mediaFilter, sourceFilter, statusFilter, pageSize])

  useEffect(() => {
    const nextKey = `${mediaFilter}|${sourceFilter}|${statusFilter}|${search.trim()}|${pageSize}|${favoritesOnly}|${tagFilter}`
    if (filterKeyRef.current !== nextKey) {
      filterKeyRef.current = nextKey
      setCurrentPage(1)
      setSelectedRows((prev) => (prev.size > 0 ? new Map() : prev))
    }
  }, [mediaFilter, sourceFilter, statusFilter, search, pageSize, favoritesOnly, tagFilter])

  useEffect(() => {
    return subscribeStudioRoute((route) => {
      if (route.viewMode === 'home' && route.homeSection === 'history') {
        const nextPage = route.historyPage ?? 1
        setCurrentPage((cur) => (cur === nextPage ? cur : nextPage))
      }
    })
  }, [])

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
  const [selectedRows, setSelectedRows] = useState<Map<string, { key: string; path?: string | null }>>(() => new Map())
  const [deleteFilesToo, setDeleteFilesToo] = useState(true)
  const [batchDeleting, setBatchDeleting] = useState(false)
  const [batchDeleteConfirmOpen, setBatchDeleteConfirmOpen] = useState(false)

  const fetchList = useCallback(async () => {
    const reqId = ++fetchSeqRef.current
    setLoading(true)
    try {
      const offset = Math.max(0, (currentPage - 1) * pageSize)
      const query: GenerationHistoryQuery = {
        mediaKind: mediaFilter,
        source: sourceFilter,
        status: statusFilter,
        search: search.trim() || undefined,
        limit: pageSize,
        offset
      }
      const res = wanted
        ? await markedHistoryPage(query, wanted, () => reqId !== fetchSeqRef.current)
        : await telaApi.listGenerationHistory(query)
      if (reqId !== fetchSeqRef.current || !res) return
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
      if (reqId !== fetchSeqRef.current) return
      pushToast('error', `加载生成历史失败：${String(err)}`)
    } finally {
      if (reqId === fetchSeqRef.current) {
        setLoading(false)
      }
    }
  }, [mediaFilter, sourceFilter, statusFilter, search, pageSize, currentPage, pushToast, wanted])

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
    return () => {
      clearTimeout(t)
      fetchSeqRef.current++
    }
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

  // Keep a compact reference for every selected page so an off-page queue input is protected too.
  const selectedRef = (rec: GenerationRecord) => ({ key: historyMarkKey(rec), path: rec.outputRelPath })
  const toggleSelect = (rec: GenerationRecord) => {
    const id = rec.id
    setSelectedRows((prev) => {
      const next = new Map(prev)
      if (next.has(id)) next.delete(id)
      else next.set(id, selectedRef(rec))
      return next
    })
  }

  const pageItemIds = useMemo(() => (page?.items || []).map((r) => r.id), [page?.items])
  const allPageSelected =
    pageItemIds.length > 0 && pageItemIds.every((id) => selectedRows.has(id))
  const isSelecting = selectionMode || selectedRows.size > 0

  const handleToggleSelectPage = () => {
    setSelectedRows((prev) => {
      const next = new Map(prev)
      if (allPageSelected) {
        pageItemIds.forEach((id) => next.delete(id))
      } else {
        page?.items.forEach((rec) => next.set(rec.id, selectedRef(rec)))
      }
      return next
    })
  }

  const handleExitSelection = () => {
    setSelectionMode(false)
    setSelectedRows(new Map())
  }

  const handleBatchDelete = async () => {
    const ids = Array.from(selectedRows.keys())
    if (ids.length === 0) return
    if (deleteFilesToo && [...selectedRows.values()].some(item => queueFiles.uses(item.path))) {
      pushToast('error', '队列仍在使用所选素材。请保留作品文件，或等任务完成后再删除。')
      return
    }
    setBatchDeleting(true)
    try {
      const removed = await telaApi.deleteGenerationRecords(ids, deleteFilesToo)
      if (removed === ids.length) {
        updateHistoryMark([...selectedRows.values()].map(item => item.key), { favorite: false, tags: [] })
      }
      setSelectedRows(new Map())
      setSelectionMode(false)
      setBatchDeleteConfirmOpen(false)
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
            {((page && page.total > 0) || isSelecting) && (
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
            {page && !wanted && page.failedCount > 0 && (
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
                已选 {selectedRows.size} 项
              </Badge>
              <Button
                variant="secondary"
                size="xs"
                disabled={pageItemIds.length === 0}
                onClick={handleToggleSelectPage}
              >
                {allPageSelected ? '取消全选本页' : `全选本页 (${pageItemIds.length})`}
              </Button>
              {selectedRows.size > 0 && (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => setSelectedRows(new Map())}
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
                disabled={selectedRows.size === 0 || batchDeleting}
                onClick={() => setBatchDeleteConfirmOpen(true)}
              >
                {batchDeleting ? <IconLoader2 className="animate-spin" /> : <IconTrash />}
                删除选中 ({selectedRows.size})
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

          <Button size="sm" variant={favoritesOnly ? 'accent' : 'outline'}
            aria-pressed={favoritesOnly} onClick={() => setFavoritesOnly(v => !v)}>
            <IconStar fill={favoritesOnly ? 'currentColor' : 'none'} /> 仅收藏
          </Button>
          <Select value={tagFilter ? 'tag:' + tagFilter : 'all'}
            onValueChange={v => setTagFilter(v.startsWith('tag:') ? v.slice(4) : '')}>
            <SelectTrigger className="w-32" aria-label="筛选作品标签"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部标签</SelectItem>
              {tags.map(t => <SelectItem value={'tag:' + t} key={t}>{t}</SelectItem>)}
            </SelectContent>
          </Select>

          <div className="relative min-w-[190px] max-w-sm flex-1">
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
              {wanted ? '请调整筛选条件，或在生成详情中收藏作品、添加标签。' : '生成的图片和视频会自动记录在这里。'}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(265px,1fr))] gap-4">
            {page.items.map((rec) => {
              const sm = statusMeta(rec.status)
              const markKey = historyMarkKey(rec)
              const mark = marks.get(markKey)
              const thumbUrl =
                rec.status === 'succeeded'
                  ? buildThumbUrl(rec.outputRelPath, rec.thumbRelPath, 480)
                  : ''
              const origImageUrl =
                rec.status === 'succeeded' && rec.mediaKind === 'image'
                  ? buildMediaUrl(rec.outputRelPath)
                  : ''

              const isChecked = selectedRows.has(rec.id)

              return (
                <div
                  key={rec.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    if (isSelecting) toggleSelect(rec)
                    else setSelected(rec)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      if (isSelecting) toggleSelect(rec)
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
                        onKeyDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation()
                          setSelectionMode(true)
                          toggleSelect(rec)
                        }}
                        className={cn(
                          'flex size-6 items-center justify-center rounded-md border transition cursor-pointer backdrop-blur-xs',
                          isChecked
                            ? 'border-[var(--studio-accent)] bg-[var(--studio-accent)] text-white opacity-100 shadow-xs'
                            : isSelecting
                              ? 'border-white/75 bg-black/55 text-transparent opacity-100 hover:border-white'
                              : 'border-white/70 bg-black/55 text-transparent opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:border-white'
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
                          onKeyDown={(e) => e.stopPropagation()}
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

                    {!isSelecting && (
                      <button type="button" aria-pressed={!!mark?.favorite}
                        aria-label={mark?.favorite ? '取消收藏' : '收藏作品'}
                        title={mark?.favorite ? '取消收藏' : '收藏作品'}
                        className={cn('absolute bottom-2 left-2 inline-flex size-8 cursor-pointer items-center justify-center rounded-full bg-black/60 backdrop-blur-xs transition hover:bg-black/80',
                          mark?.favorite ? 'text-amber-300' : 'text-white')}
                        onKeyDown={e => e.stopPropagation()}
                        onClick={e => {
                          e.stopPropagation()
                          updateHistoryMark([markKey], { favorite: !mark?.favorite })
                        }}>
                        <IconStar className="size-4" fill={mark?.favorite ? 'currentColor' : 'none'} />
                      </button>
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

                    {!!mark?.tags.length && (
                      <div className="flex flex-wrap gap-1.5">
                        {mark.tags.slice(0, 3).map(label => (
                          <button type="button" key={label} title={'按标签筛选 ' + label}
                            className="max-w-full cursor-pointer truncate rounded-md bg-[var(--studio-surface-2)] px-2 py-0.5 text-xs text-muted-foreground hover:text-[var(--studio-accent)]"
                            onKeyDown={e => e.stopPropagation()}
                            onClick={e => { e.stopPropagation(); setTagFilter(label) }}>#{label}</button>
                        ))}
                        {mark.tags.length > 3 && <span className="text-xs text-muted-foreground">+{mark.tags.length - 3}</span>}
                      </div>
                    )}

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
        onDeleted={rec => {
          setSelectedRows(prev => {
            const next = new Map(prev)
            next.delete(rec.id)
            return next
          })
          void fetchList()
        }}
      />

      {/* 批量删除确认弹窗 */}
      <Dialog
        open={batchDeleteConfirmOpen}
        onOpenChange={(v) => {
          if (!batchDeleting) setBatchDeleteConfirmOpen(v)
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>确认批量删除 {selectedRows.size} 条记录？</DialogTitle>
            <DialogDescription>
              {deleteFilesToo
                ? `将永久删除所选 ${selectedRows.size} 条历史记录及其关联的独立输出文件，此操作不可撤销。`
                : `将移除所选 ${selectedRows.size} 条历史记录（保留磁盘上的输出文件），此操作不可撤销。`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="secondary"
              disabled={batchDeleting}
              onClick={() => setBatchDeleteConfirmOpen(false)}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              disabled={batchDeleting || selectedRows.size === 0}
              onClick={() => void handleBatchDelete()}
            >
              {batchDeleting ? <IconLoader2 className="animate-spin" /> : <IconTrash />}
              {batchDeleting ? '删除中…' : '确认删除'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
