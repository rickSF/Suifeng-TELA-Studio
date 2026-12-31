// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
import React, { useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, Download, Film, FolderOpen, Loader2, Play, Sparkles } from 'lucide-react'
import { openMediaLightbox } from '@pixlab-studio/studio'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/primitives'
import {
  buildMediaUrlFromExportPath,
  isTauriRuntime,
  telaApi,
  triggerBrowserDownload
} from '@/shared/lib/telaBridge'
import {
  computeCanvasDimensions,
  getActiveShotTake,
  getShotTimelineDuration
} from '@/shared/lib/directorHelpers'
import { useStudioStore } from '@/stores/useStudioStore'
import { cn } from '@/lib/utils'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
}

type ScaleMode = 'native' | 'canvas' | '1080p' | 'upscale'
type ExportUpscalerKey = 'relayvsr' | 'relayvsr-x4' | 'seedvr2' | 'seedvr2-7b' | 'ffmpeg'

export const ExportMovieDialog: React.FC<Props> = ({ open, onOpenChange }) => {
  const project = useStudioStore((s) => s.activeProject)
  const doctor = useStudioStore((s) => s.doctor)
  const paths = useStudioStore((s) => s.paths)
  const pushToast = useStudioStore((s) => s.pushToast)
  const isDesktop = isTauriRuntime()

  const [scaleMode, setScaleMode] = useState<ScaleMode>('native')
  const [selectedUpscaler, setSelectedUpscaler] = useState<ExportUpscalerKey>('relayvsr')
  const [keepAudio, setKeepAudio] = useState(true)
  const [exporting, setExporting] = useState(false)
  const [exportedPath, setExportedPath] = useState<string | null>(null)

  const inv = doctor?.inventory
  const upscalerOptions = useMemo<
    Array<{ key: ExportUpscalerKey; label: string; factor: number; desc: string; ready: boolean }>
  >(
    () => [
      {
        key: 'relayvsr',
        label: 'RelayVSR 极速 2x',
        factor: 2,
        desc: '速度快、清晰锐利',
        ready: Boolean(inv?.hasRelayvsr)
      },
      {
        key: 'relayvsr-x4',
        label: 'RelayVSR 极速 4x',
        factor: 4,
        desc: '四倍超清，适合 4K 输出',
        ready: Boolean(inv?.hasRelayvsrX4)
      },
      {
        key: 'seedvr2',
        label: 'SeedVR2 3B 质感 2x',
        factor: 2,
        desc: '自然纹理重建，细节更柔和',
        ready: Boolean(inv?.hasSeedvr23b || inv?.hasSeedvr2)
      },
      {
        key: 'seedvr2-7b',
        label: 'SeedVR2 7B Sharp 2x',
        factor: 2,
        desc: '旗舰细节还原与锐度',
        ready: Boolean(inv?.hasSeedvr27b)
      },
      {
        key: 'ffmpeg',
        label: 'FFmpeg 快速 2x 缩放',
        factor: 2,
        desc: '纯 CPU 封装拉伸（不耗显存）',
        ready: true
      }
    ],
    [inv]
  )

  const activeUpscaler = useMemo(() => {
    const cur = upscalerOptions.find((u) => u.key === selectedUpscaler && u.ready)
    return cur || upscalerOptions.find((u) => u.ready) || upscalerOptions[upscalerOptions.length - 1]
  }, [upscalerOptions, selectedUpscaler])

  const stats = useMemo(() => {
    if (!project) return null
    const rendered: Array<{ title: string; dur: number; w: number; h: number }> = []
    let skipped = 0
    let maxW = 0
    let maxH = 0
    for (const s of project.shots) {
      const t = getActiveShotTake(s)
      if (t) {
        const w = t.width || 0
        const h = t.height || 0
        if (w * h > maxW * maxH) {
          maxW = w
          maxH = h
        }
        rendered.push({
          title: s.title,
          dur: getShotTimelineDuration(s),
          w,
          h
        })
      } else {
        skipped += 1
      }
    }
    const base = computeCanvasDimensions(
      project.canvas.aspectRatio,
      project.canvas.megapixels,
      project.canvas.customWidth,
      project.canvas.customHeight
    )
    const ratio = base.width / Math.max(1, base.height)
    const dims1080 =
      ratio >= 1
        ? { w: Math.round((1080 * ratio) / 2) * 2, h: 1080 }
        : { w: 1080, h: Math.round(1080 / ratio / 2) * 2 }

    const nativeDims =
      maxW >= 256 && maxH >= 256 ? { w: maxW, h: maxH } : { w: base.width, h: base.height }

    const tracks = project.audioTracks || []
    const anySolo = tracks.some((t) => t.solo)
    const activeAudioClips = tracks
      .filter((t) => !t.muted && (!anySolo || t.solo))
      .reduce((acc, t) => acc + t.clips.filter((c) => !c.muted).length, 0)

    return {
      rendered,
      skipped,
      activeAudioClips,
      totalDur: rendered.reduce((acc, x) => acc + x.dur, 0),
      base,
      nativeDims,
      dims1080
    }
  }, [project])

  if (!project || !stats) return null

  const upFactor = activeUpscaler.factor
  const upDims =
    activeUpscaler.key === 'ffmpeg'
      ? { w: Math.min(3840, stats.nativeDims.w * 2), h: Math.min(2160, stats.nativeDims.h * 2) }
      : { w: stats.nativeDims.w * upFactor, h: stats.nativeDims.h * upFactor }

  const scaleOptions: Array<{ key: ScaleMode; title: string; res: string; desc: string }> = [
    {
      key: 'native',
      title: '保持成片最高清晰度',
      res: `${stats.nativeDims.w}×${stats.nativeDims.h}`,
      desc: '自动匹配已超清或原始成片最高分辨率'
    },
    {
      key: '1080p',
      title: '1080p 全高清',
      res: `${stats.dims1080.w}×${stats.dims1080.h}`,
      desc: '适合 B站 / 抖音 / YouTube 标准发布'
    },
    {
      key: 'upscale',
      title: '超清放大后导出',
      res: `${upDims.w}×${upDims.h}`,
      desc: '合并后调用所选超清算法输出高分辨率成片'
    },
    {
      key: 'canvas',
      title: '匹配工程画布',
      res: `${stats.base.width}×${stats.base.height}`,
      desc: '按当前工程画布规格轻量快速导出'
    }
  ]

  const handleStartExport = async () => {
    const targetPath = await telaApi.pickExportMoviePath(project.title || 'TELA成片')
    if (!targetPath) return
    setExporting(true)
    setExportedPath(null)
    try {
      const apiScaleMode = scaleMode === 'upscale' ? '2x' : scaleMode
      const apiUpscaler =
        scaleMode === 'upscale' && activeUpscaler.key !== 'ffmpeg' ? activeUpscaler.key : null
      const saved = await telaApi.exportProjectMovie(
        project.id,
        targetPath,
        apiScaleMode,
        !keepAudio,
        apiUpscaler
      )
      setExportedPath(saved)
      if (!isDesktop) {
        triggerBrowserDownload(saved)
      }
      pushToast(
        'success',
        apiUpscaler
          ? `已完成 ${activeUpscaler.label} 超清合并导出`
          : isDesktop
            ? '完整影片已合并导出'
            : '完整影片已合并完成，正在开始下载'
      )
    } catch (err) {
      pushToast('error', String(err))
    } finally {
      setExporting(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v && exporting) {
          pushToast('info', '正在导出影片，请等待完成')
          return
        }
        if (!v) setExportedPath(null)
        onOpenChange(v)
      }}
    >
      <DialogContent className="flex max-h-[90vh] max-w-xl flex-col overflow-hidden">
        <DialogHeader className="shrink-0">
          <div className="flex items-center gap-2.5">
            <DialogTitle>合并导出完整影片 (MP4)</DialogTitle>
            <Badge variant="secondary" className="font-mono tabular-nums">
              {project.canvas.fps}fps · H.264
            </Badge>
          </div>
          <DialogDescription>
            将所有已渲染分镜按时间轴顺序（含首尾裁剪）无缝合并，自动统一画面尺寸与立体声音轨
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pt-2 pr-1">
          {/* 汇总条 */}
          <div className="flex items-center justify-between rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/55 px-4 py-3 text-sm">
            <div className="flex items-center gap-2.5">
              <Film className="size-5 text-[var(--studio-accent)]" />
              <span className="font-semibold text-foreground">
                将导出 {stats.rendered.length} / {project.shots.length} 个分镜
              </span>
            </div>
            <span className="font-mono text-xs font-semibold tabular-nums text-muted-foreground">
              总时长约 {stats.totalDur.toFixed(1)}s
            </span>
          </div>

          {stats.skipped > 0 && (
            <div className="flex items-center gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-[13px] text-amber-800 dark:text-amber-200">
              <AlertTriangle className="size-4 shrink-0" />
              <span>有 {stats.skipped} 个分镜尚未生成成片，导出时将自动跳过。
                {project.syncToAudio && '跳过镜头会使后续画面与音轨错位，建议先用「仅生成未出片」补齐。'}
              </span>
            </div>
          )}

          {/* 分辨率档位 */}
          <div className="flex flex-col gap-2">
            <span className="text-sm font-semibold text-foreground">导出分辨率规格</span>
            <div className="grid grid-cols-2 gap-2.5">
              {scaleOptions.map((opt) => {
                const active = scaleMode === opt.key
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setScaleMode(opt.key)}
                    className={cn(
                      'flex flex-col gap-1 rounded-xl border p-3 text-left transition cursor-pointer',
                      active
                        ? 'border-[var(--studio-accent)] bg-blue-500/8 ring-1 ring-blue-500/20'
                        : 'border-[var(--studio-border)] bg-[var(--studio-surface-2)]/45 hover:bg-[var(--studio-surface-2)]'
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-foreground">{opt.title}</span>
                      <span className="font-mono text-xs text-muted-foreground tabular-nums">{opt.res}</span>
                    </div>
                    <span className="text-xs text-muted-foreground">{opt.desc}</span>
                  </button>
                )
              })}
            </div>
          </div>

          {/* 放大算法选择（选中「超清放大后导出」时展开） */}
          {scaleMode === 'upscale' && (
            <div className="flex flex-col gap-2 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40 p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                  <Sparkles className="size-3.5 text-[var(--studio-accent)]" />
                  选择放大算法
                </span>
                <span className="font-mono text-muted-foreground tabular-nums">
                  {activeUpscaler.label}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {upscalerOptions.map((u) => {
                  const active = activeUpscaler.key === u.key
                  return (
                    <button
                      key={u.key}
                      type="button"
                      disabled={!u.ready}
                      onClick={() => setSelectedUpscaler(u.key)}
                      className={cn(
                        'flex flex-col gap-0.5 rounded-lg border px-2.5 py-2 text-left transition',
                        !u.ready
                          ? 'cursor-not-allowed border-[var(--studio-border)]/50 bg-[var(--studio-surface)]/40 opacity-45'
                          : active
                            ? 'cursor-pointer border-[var(--studio-accent)] bg-blue-500/10 ring-1 ring-blue-500/20'
                            : 'cursor-pointer border-[var(--studio-border)] bg-[var(--studio-surface)] hover:border-[var(--studio-accent)]/50'
                      )}
                    >
                      <div className="flex items-center justify-between gap-1 text-xs font-semibold text-foreground">
                        <span className="truncate">{u.label}</span>
                        {!u.ready && (
                          <span className="shrink-0 text-[10px] font-normal text-muted-foreground">
                            未安装
                          </span>
                        )}
                      </div>
                      <span className="truncate text-[11px] text-muted-foreground">{u.desc}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {/* 音频开关 */}
          <div className="flex items-center justify-between rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/45 px-4 py-3 text-sm">
            <div>
              <div className="font-medium text-foreground">
                保留并混音立体声音轨 (AAC 192k)
              </div>
              <div className="mt-0.5 text-xs text-muted-foreground">
                {stats.activeAudioClips > 0
                  ? `将同步混入时间轴上 ${stats.activeAudioClips} 段独立音频（音效 / 旁白 / 音乐）${project.videoTrackMuted ? '，主视频原声已静音' : ''}`
                  : project.videoTrackMuted
                    ? '主视频音轨当前已静音，无额外独立音轨'
                    : '无音轨分镜自动补齐静音过渡，关闭则输出纯画面 MP4'}
              </div>
            </div>
            <Switch checked={keepAudio} onCheckedChange={setKeepAudio} />
          </div>

          {/* 导出完成结果卡 */}
          {exportedPath && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3.5">
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <CheckCircle2 className="size-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-foreground">成片导出成功</div>
                  <div className="truncate font-mono text-xs text-muted-foreground">{exportedPath}</div>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {isDesktop ? (
                  <>
                    <Button size="sm" variant="secondary" onClick={() => void telaApi.openLocalPath(exportedPath)}>
                      <Play className="fill-current" />
                      立即播放
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => void telaApi.revealLocalPath(exportedPath)}>
                      <FolderOpen />
                      打开目录
                    </Button>
                  </>
                ) : (
                  <>
                    {buildMediaUrlFromExportPath(exportedPath, paths?.rootDir) && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          const url = buildMediaUrlFromExportPath(exportedPath, paths?.rootDir)
                          if (url) {
                            openMediaLightbox({
                              url,
                              kind: 'video',
                              title: `${project.title} · 导出成片`
                            })
                          }
                        }}
                      >
                        <Play className="fill-current" />
                        在线预览
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => triggerBrowserDownload(exportedPath)}
                    >
                      <Download />
                      下载 MP4
                    </Button>
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="shrink-0">
          <Button variant="secondary" disabled={exporting} onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          <Button
            size="default"
            disabled={exporting || stats.rendered.length === 0}
            onClick={() => void handleStartExport()}
          >
            {exporting ? <Loader2 className="animate-spin" /> : <Film />}
            {exporting
              ? scaleMode === 'upscale' && activeUpscaler.key !== 'ffmpeg'
                ? `正在 ${activeUpscaler.label} 超清导出…`
                : '正在合成 MP4…'
              : isDesktop
                ? '选择路径并导出'
                : '合并并下载 MP4'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
