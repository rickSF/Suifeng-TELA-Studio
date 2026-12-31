import { enqueue, useQueue, pending } from '@/stores/renderQueue'
import React, { useEffect, useState } from 'react'
import { Check, History, Plus, Sparkles, Upload, X } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/input'
import { Slider, Tabs, TabsList, TabsTrigger } from '@/components/ui/controls'
import { Switch } from '@/components/ui/primitives'
import { Badge } from '@/components/ui/badge'
import { HistoryAssetPickerModal } from '@/components/studio/HistoryAssetPickerModal'
import { buildMediaUrl, buildThumbUrl, telaApi } from '@/shared/lib/telaBridge'
import { StudioImage } from '@pixlab-studio/studio'
import {
  computeImageDimensions,
  createAssetId,
  getNextSlotIndexForProject
} from '@/shared/lib/directorHelpers'
import { useStudioStore } from '@/stores/useStudioStore'
import type { DirectorMediaRef, HistoryAssetItem } from '@/shared/types/director'

interface Props {
  open: boolean
  target: 'sharedCast' | 'startFrame' | 'endFrame'
  onClose: () => void
}

export const DirectorQuickWorkshopModal: React.FC<Props> = ({ open, target, onClose }) => {
  const project = useStudioStore((s) => s.activeProject)
  const doctor = useStudioStore((s) => s.doctor)
  const updateProject = useStudioStore((s) => s.updateProject)
  const updateActiveShot = useStudioStore((s) => s.updateActiveShot)
  const pushToast = useStudioStore((s) => s.pushToast)
  const hasIdeogram = Boolean(doctor?.inventory.hasIdeogram)
  const hasH3Image = Boolean(doctor?.inventory.hasH3Image)
  const hasLatentUpscaler3d = Boolean(doctor?.inventory.hasLatentUpscaler3d)

  const [mode, setMode] = useState<'generate' | 'edit'>('generate')
  const [imageModel, setImageModel] = useState<'auto' | 'h3_image' | 'ideogram'>('auto')
  const [megapixels, setMegapixels] = useState<number>(1.0)
  const [prompt, setPrompt] = useState('')
  const [sourceMedia, setSourceMedia] = useState<DirectorMediaRef | null>(null)
  const [refRelPaths, setRefRelPaths] = useState<string[]>([])
  const [snapback, setSnapback] = useState(true)
  const [secondPass, setSecondPass] = useState(false)
  const [secondPassScale, setSecondPassScale] = useState<number>(1.5)
  const [secondPassDenoise, setSecondPassDenoise] = useState<number>(0.38)
  const [ticket, setTicket] = useState<string>()
  const result = useQueue(s => s.workshop?.id === ticket ? s.workshop?.item : undefined)
  const generating = useQueue(s => s.rows.some(r => r.id === ticket && pending(r)))
  const [historyPickerTarget, setHistoryPickerTarget] = useState<'source' | 'refs' | null>(null)
  const effectiveIsIdeogram =
    imageModel === 'ideogram' || (imageModel === 'auto' && mode === 'edit' && hasIdeogram)
  const effectiveIsH3Image =
    imageModel === 'h3_image' || (imageModel === 'auto' && mode === 'generate' && hasH3Image)

  // 切换工程时清空跨工程瞬态（避免把旧工程的 relPath 写入新工程）
  useEffect(() => {
    setTicket(undefined)
    setSourceMedia(null)
    setRefRelPaths([])
    setPrompt('')
    setHistoryPickerTarget(null)
  }, [project?.id])

  // 重新打开或切换插入目标时清理上次结果预览
  useEffect(() => {
    if (open) {
      setTicket(undefined)
    }
  }, [open, target])

  if (!project) return null

  const effectiveMp = effectiveIsH3Image ? megapixels : Math.min(4.0, megapixels)
  const dims = computeImageDimensions(
    project.canvas.aspectRatio,
    effectiveMp,
    project.canvas.customWidth || 1024,
    project.canvas.customHeight || 1024
  )

  const handlePickSource = async () => {
    const files = await telaApi.pickMediaFiles('image', false)
    if (!files.length) return
    try {
      const res = await telaApi.importProjectMedia(project.id, files[0], 'image')
      setSourceMedia(res.media)
      setMode('edit')
    } catch (err) {
      pushToast('error', String(err))
    }
  }

  const handleAddExtraRefs = async () => {
    const remaining = Math.max(0, 4 - refRelPaths.length)
    if (remaining <= 0) return
    const files = await telaApi.pickMediaFiles('image', true)
    if (!files.length) return
    try {
      const added: string[] = []
      for (const f of files.slice(0, remaining)) {
        const res = await telaApi.importProjectMedia(project.id, f, 'image')
        added.push(res.media.relPath)
      }
      setRefRelPaths((prev) => Array.from(new Set([...prev, ...added])).slice(0, 4))
    } catch (err) {
      pushToast('error', String(err))
    }
  }

  const handleHistoryPicked = async (picked: HistoryAssetItem[]) => {
    if (!picked.length || !historyPickerTarget) return
    try {
      if (historyPickerTarget === 'source') {
        const res = await telaApi.importProjectMediaFromRel(project.id, picked[0].relPath, 'image')
        setSourceMedia(res.media)
        setMode('edit')
        return
      }
      const rem = Math.max(0, 4 - refRelPaths.length)
      const added: string[] = []
      for (const it of picked.slice(0, rem)) {
        const res = await telaApi.importProjectMediaFromRel(project.id, it.relPath, 'image')
        added.push(res.media.relPath)
      }
      setRefRelPaths((prev) => Array.from(new Set([...prev, ...added])).slice(0, 4))
    } catch (err) {
      pushToast('error', String(err))
    }
  }

  const handleGenerate = async () => {
    if (!prompt.trim()) {
      pushToast('error', '请输入画面描述')
      return
    }
    if (mode === 'edit' && !sourceMedia) {
      pushToast('error', '请先选择需要修改的原图')
      return
    }
    const id = enqueue([{ title: prompt.trim(), detail: dims.width + ' × ' + dims.height,
      projectId: project.id, projectName: project.title, work: { kind: 'workshop', request: {
        projectId: project.id,
        mode,
        prompt: prompt.trim(),
        width: dims.width,
        height: dims.height,
        model: imageModel === 'auto' ? null : imageModel,
        sourceRelPath: mode === 'edit' ? sourceMedia?.relPath || null : null,
        refRelPaths,
        snapback: mode === 'edit' && effectiveIsIdeogram ? snapback : null,
        secondPass,
        secondPassScale: secondPass ? secondPassScale : undefined,
        secondPassDenoise: secondPass ? secondPassDenoise : undefined
      } } }])
    if (id) setTicket(id)
  }

  const handleApply = () => {
    if (!result) return
    if (target === 'sharedCast') {
      updateProject((p) => ({
        ...p,
        shared: {
          ...p.shared,
          images: [
            ...p.shared.images,
            {
              id: createAssetId(),
              kind: 'image',
              slotIndex: getNextSlotIndexForProject(p, 'image'),
              alias: prompt.trim().slice(0, 10) || 'AI素材',
              relPath: result.media.relPath,
              originalName: result.media.originalName
            }
          ]
        }
      }))
      pushToast('success', '已添加到剧组图片库')
    } else if (target === 'startFrame') {
      updateActiveShot((s) => ({
        ...s,
        startFrame: result.media,
        mode: s.endFrame?.relPath ? 'fl2v' : s.mode === 't2v' || s.mode === 'r2v' ? 'i2v' : s.mode
      }))
      pushToast('success', '已设为当前分镜首帧')
    } else {
      updateActiveShot((s) => ({
        ...s,
        endFrame: result.media,
        mode: 'fl2v'
      }))
      pushToast('success', '已设为当前分镜尾帧')
    }
    setTicket(undefined)
    onClose()
  }

  const resOptions = effectiveIsH3Image
    ? [
        { mp: 1.0, label: '1K' },
        { mp: 2.2, label: '2K' },
        { mp: 4.0, label: '4K' },
        { mp: 8.0, label: '8MP' },
        { mp: 16.0, label: '16MP' }
      ]
    : [
        { mp: 1.0, label: '1K' },
        { mp: 2.2, label: '2K' },
        { mp: 4.0, label: '4K' }
      ]

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="flex max-h-[90vh] max-w-3xl flex-col overflow-hidden">
        <DialogHeader className="shrink-0">
          <div className="flex items-center gap-2.5">
            <DialogTitle>AI 快速造图与修图</DialogTitle>
            <Badge variant="secondary" className="font-mono">
              {dims.width}×{dims.height}
            </Badge>
          </div>
          <DialogDescription>生成角色定妆照、场景底图或基于原图快速换装改图</DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 grid-cols-12 gap-5 overflow-y-auto pt-2 pr-1">
          <div className="col-span-5 flex flex-col gap-3">
            <Tabs value={mode} onValueChange={(v) => setMode(v as 'generate' | 'edit')}>
              <TabsList className="w-full grid grid-cols-2">
                <TabsTrigger value="generate">文生图</TabsTrigger>
                <TabsTrigger value="edit">图片编辑</TabsTrigger>
              </TabsList>
            </Tabs>

            {(hasH3Image || hasIdeogram) && (
              <div className="grid grid-cols-3 gap-1 rounded-xl bg-[var(--studio-surface-2)] p-1 text-xs font-medium">
                {[
                  { key: 'auto' as const, label: '自动推荐', ready: true },
                  { key: 'h3_image' as const, label: 'H3 16MP', ready: hasH3Image },
                  { key: 'ideogram' as const, label: 'Ideogram 4.6', ready: hasIdeogram }
                ].map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    disabled={!opt.ready}
                    onClick={() => {
                      setImageModel(opt.key)
                      if (opt.key === 'ideogram' && megapixels > 4.0) setMegapixels(4.0)
                    }}
                    className={
                      imageModel === opt.key
                        ? 'rounded-lg bg-[var(--studio-surface)] py-1.5 text-foreground shadow-xs cursor-pointer'
                        : 'rounded-lg py-1.5 text-muted-foreground hover:text-foreground disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed'
                    }
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">分辨率</span>
              <div
                className={
                  resOptions.length > 3
                    ? 'grid grid-cols-5 gap-1 text-xs font-semibold'
                    : 'grid grid-cols-3 gap-1.5 text-xs font-semibold'
                }
              >
                {resOptions.map((opt) => (
                  <button
                    key={opt.mp}
                    type="button"
                    onClick={() => setMegapixels(opt.mp)}
                    className={
                      effectiveMp === opt.mp
                        ? 'rounded-lg bg-[var(--studio-primary)] py-1.5 text-[var(--studio-primary-ink)] cursor-pointer'
                        : 'rounded-lg bg-[var(--studio-surface-2)] py-1.5 text-muted-foreground hover:text-foreground cursor-pointer'
                    }
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {mode === 'edit' && (
              <div className="flex flex-col gap-2.5">
                {sourceMedia ? (
                  <div className="relative h-36 overflow-hidden rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]">
                    <StudioImage
                      src={buildThumbUrl(sourceMedia.relPath, null, 480)}
                      fallbackSrc={buildMediaUrl(sourceMedia.relPath)}
                      fallbackLabel="原图加载失败"
                      alt=""
                      draggable={false}
                      className="size-full object-cover"
                    />
                    <div className="absolute bottom-2 right-2 flex items-center gap-1.5">
                      <Button
                        size="xs"
                        variant="secondary"
                        onClick={() => setHistoryPickerTarget('source')}
                      >
                        <History className="size-3.5" />
                        历史选
                      </Button>
                      <Button size="xs" variant="secondary" onClick={handlePickSource}>
                        换图
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    <button
                      type="button"
                      onClick={handlePickSource}
                      className="flex w-full flex-col items-center gap-2 rounded-xl border border-dashed border-[var(--studio-border-strong)] py-5 text-sm text-muted-foreground transition hover:border-[var(--studio-accent)] hover:text-foreground cursor-pointer"
                    >
                      <Upload className="size-5" />
                      选择原图
                    </button>
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => setHistoryPickerTarget('source')}
                      className="w-full"
                    >
                      <History className="size-3.5" />
                      从历史上传中选择原图
                    </Button>
                  </div>
                )}

                {effectiveIsIdeogram && (
                  <div className="flex items-center justify-between rounded-xl bg-[var(--studio-surface-2)]/60 px-3.5 py-2 text-xs">
                    <span className="text-foreground">保持原图背景不变</span>
                    <Switch checked={snapback} onCheckedChange={setSnapback} />
                  </div>
                )}
              </div>
            )}

            {/* 多参考图融合（Ideogram 4.6 / 参考生图） */}
            {(effectiveIsIdeogram || mode === 'edit') && (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>多图参考（选填，最多 4 张）</span>
                  {refRelPaths.length < 4 && (
                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => setHistoryPickerTarget('refs')}
                        className="inline-flex items-center gap-1 font-medium text-muted-foreground hover:text-[var(--studio-accent)] cursor-pointer"
                      >
                        <History className="size-3.5" />
                        历史选
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleAddExtraRefs()}
                        className="inline-flex items-center gap-1 font-medium text-[var(--studio-accent)] hover:underline cursor-pointer"
                      >
                        <Plus className="size-3.5" />
                        添加参考图
                      </button>
                    </div>
                  )}
                </div>
                {refRelPaths.length > 0 && (
                  <div className="grid grid-cols-4 gap-1.5">
                    {refRelPaths.map((rp) => (
                      <div
                        key={rp}
                        className="group relative aspect-square overflow-hidden rounded-lg border border-[var(--studio-border)]"
                      >
                        <StudioImage
                          src={buildThumbUrl(rp, null, 240)}
                          fallbackSrc={buildMediaUrl(rp)}
                          compact
                          loading="lazy"
                          draggable={false}
                          alt=""
                          className="size-full object-cover"
                        />
                        <button
                          type="button"
                          onClick={() => setRefRelPaths((prev) => prev.filter((x) => x !== rp))}
                          className="absolute right-0.5 top-0.5 flex size-5 items-center justify-center rounded-full bg-black/70 text-white opacity-0 group-hover:opacity-100 hover:bg-rose-600 cursor-pointer"
                        >
                          <X className="size-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-col gap-2 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/45 p-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="font-medium text-foreground">二次采样细化</span>
                  {secondPass && (
                    <Badge variant="accent" className="px-1.5 py-0 text-[10px]">
                      {mode === 'generate' &&
                      !effectiveIsIdeogram &&
                      hasLatentUpscaler3d &&
                      secondPassScale > 1.05
                        ? '潜空间放大'
                        : '二轮精修'}
                    </Badge>
                  )}
                </div>
                <Switch checked={secondPass} onCheckedChange={setSecondPass} />
              </div>
              {secondPass && (
                <div className="flex flex-col gap-2 border-t border-[var(--studio-border)]/70 pt-2">
                  <div className="grid grid-cols-3 gap-1">
                    {[
                      { val: 1, label: '1x 原尺寸' },
                      { val: 1.5, label: '1.5x' },
                      { val: 2, label: '2x' }
                    ].map((opt) => (
                      <button
                        key={opt.val}
                        type="button"
                        onClick={() => setSecondPassScale(opt.val)}
                        className={
                          secondPassScale === opt.val
                            ? 'rounded-md bg-[var(--studio-primary)] py-1 font-semibold text-[var(--studio-primary-ink)] cursor-pointer'
                            : 'rounded-md bg-[var(--studio-surface)] py-1 text-muted-foreground hover:text-foreground cursor-pointer'
                        }
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-col gap-1">
                    <div className="flex justify-between text-[11.5px] text-muted-foreground">
                      <span>精修重绘幅度</span>
                      <span className="font-mono tabular-nums text-foreground">
                        {secondPassDenoise.toFixed(2)}
                      </span>
                    </div>
                    <Slider
                      min={0.15}
                      max={0.75}
                      step={0.05}
                      value={[secondPassDenoise]}
                      onValueChange={([v]) => setSecondPassDenoise(v)}
                    />
                  </div>
                </div>
              )}
            </div>

            <Textarea
              rows={4}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={
                mode === 'edit'
                  ? '描述需要修改的部分，例如：将外套换成深灰羊毛大衣，保留脸部和场景不变'
                  : '描述角色或场景底图，例如：写实电影剧照，黑发年轻女性站在雨后街头咖啡馆前，35mm 镜头'
              }
            />

            <Button size="lg" onClick={handleGenerate} className="w-full">
              <Sparkles />
              {generating ? '再加入队列' : '生成图片'}
            </Button>
          </div>

          <div className="studio-stage-bg col-span-7 flex min-h-[380px] flex-col items-center justify-center gap-3.5 rounded-xl border border-[var(--studio-border)] p-4">
            {result ? (
              <>
                <StudioImage
                  src={result.url}
                  fallbackLabel="结果图片加载失败"
                  alt=""
                  draggable={false}
                  className="max-h-[320px] max-w-full rounded-xl object-contain shadow-lg"
                />
                <Button variant="accent" size="pill" onClick={handleApply}>
                  <Check />
                  {target === 'sharedCast'
                    ? '加入剧组图片库'
                    : target === 'startFrame'
                      ? '设为分镜首帧'
                      : '设为分镜尾帧'}
                </Button>
              </>
            ) : (
              <span className="text-sm text-muted-foreground">生成结果将在此预览</span>
            )}
          </div>
        </div>
      </DialogContent>

      {historyPickerTarget && (
        <HistoryAssetPickerModal
          open={Boolean(historyPickerTarget)}
          onClose={() => setHistoryPickerTarget(null)}
          allowedTypes={['image']}
          defaultType="image"
          multiple={historyPickerTarget === 'refs'}
          maxSelect={historyPickerTarget === 'refs' ? Math.max(1, 4 - refRelPaths.length) : 1}
          title={
            historyPickerTarget === 'source'
              ? '从历史素材选择编辑原图'
              : '从历史素材选择多图参考'
          }
          onConfirm={handleHistoryPicked}
        />
      )}
    </Dialog>
  )
}
