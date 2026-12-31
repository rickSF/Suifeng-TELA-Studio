// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  IconAlertTriangle,
  IconArrowUpRight,
  IconBolt,
  IconBox,
  IconCheck,
  IconCircleCheck,
  IconCopy,
  IconCpu,
  IconDatabase,
  IconDownload,
  IconFolderOpen,
  IconFolderSymlink,
  IconMicrophone,
  IconMessage,
  IconPhoto,
  IconPlayerStop,
  IconRefresh,
  IconSearch,
  IconSparkles,
  IconTrash,
  IconVideo,
  IconWand,
  IconX
} from '@tabler/icons-react'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/primitives'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/controls'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/popover'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DEFAULT_QUARK } from '@/features/kit/KitUi'
import { creationModelState, kitModels } from '@/features/kit/models'
import { BRAND_CONFIG } from '@/shared/constants/brand'
import { ServerFolderDialog } from '@/components/studio/ServerFolderDialog'
import { formatBytes } from '@/shared/lib/directorHelpers'
import { copyTextToClipboard, isTauriRuntime, telaApi, type KitStatus, type StudioModelAsset } from '@/shared/lib/telaBridge'
import { readLocalJson, writeLocalJson } from '@/shared/lib/studioStorage'
import { useStudioStore } from '@/stores/useStudioStore'
import type { ModelFileSpec, ModelPackInfo, ModelsStorageSummary } from '@/shared/types/director'
import { cn } from '@/lib/utils'

type PackFilter = 'all' | 'core' | 'image' | 'audio' | 'llm' | 'turbo' | 'upscale' | 'editing' | 'installed'

const MODEL_PREFS_KEY = 'tela-studio:models-prefs:v1'
const VALID_PACK_FILTERS: ReadonlySet<PackFilter> = new Set([
  'all',
  'core',
  'image',
  'audio',
  'llm',
  'turbo',
  'upscale',
  'editing',
  'installed'
])

const needsDownload = (f: ModelFileSpec) => !f.installed && !f.reusableName
const isCovered = (p: ModelPackInfo) => !p.files.some(needsDownload)

const roles: Record<string, string> = {
  tts: '音色配音', design: '音色设计', asr: '语音识别', align: '字幕对齐',
  llm: '文本推理', projector: '多模态读图', refmod: '角色固定卡', dial: '控制参数'
}
const locations = { shared: '共享目录', local: '当前模型目录', workbench: '语音工作台' }
function AssetCard({ asset, kit }: { asset: StudioModelAsset; kit: KitStatus }) {
  const { name, kind, source, bytes, ready, files, missing } = asset
  const runtime = kind === 'design' ? kit.audio.designRuntime
    : asset.category === 'audio' ? kit.audio.runtime && kit.audio.ffmpeg
    : asset.category === 'llm' ? !!kit.llamaServerPath : true
  const selected = (kind === 'projector' ? kit.llmMmprojPath : kit.llmModelPath)?.replace(/\\/g, '/')
  const isActive = asset.category === 'llm' && ready && (asset.active ??
    files.some(file => selected?.endsWith('/' + file.replace(/\\/g, '/'))))
  return (
    <Card className="min-w-0 gap-4">
      <CardHeader className="gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary">{roles[kind] ?? kind}</Badge>
          {files.length > 0 && <span className="text-xs text-muted-foreground">{locations[source]} · {formatBytes(bytes)}</span>}
          {isActive && <Badge variant="secondary">当前使用</Badge>}
          <span className={cn('ml-auto text-xs font-medium', ready && runtime ? 'text-emerald-600' : 'text-amber-600')}>
            {!ready ? files.length ? '缺少文件' : '未找到模型' : !runtime ? '缺少运行环境' : '权重已就绪'}
          </span>
        </div>
        <CardTitle className="break-all text-base">{name}</CardTitle>
        {kind === 'design' && <CardDescription>用文字描述音色，在「配音与字幕 → 音色设计」试听。仅限研究或非商业用途。</CardDescription>}
        {kind === 'projector' && <CardDescription>与同目录的主模型配对。纯文本推理无需读图组件。</CardDescription>}
        {ready && !runtime && <CardDescription>已找到模型，请检查当前算力端的 {kind === 'design' ? 'Breeze TTS 2（tools/breeze）' : asset.category === 'llm' ? 'llama-server' : '音频引擎和 FFmpeg'} 运行环境。</CardDescription>}
      </CardHeader>
      <CardContent className="min-w-0 space-y-2 text-xs">
        {!ready && <p className="text-muted-foreground">请把缺少的文件放入模型目录对应位置，再点「刷新扫描」。</p>}
        {missing.map(path => <p key={path} className="break-all text-amber-600">缺少 · {path}</p>)}
        {files.length > 0 && <details open={files.length <= 3}>
          <summary className="cursor-pointer text-muted-foreground">已识别 {files.length} 个文件</summary>
          {files.map(path => <p key={path} className="mt-1 break-all rounded-lg bg-[var(--studio-surface-2)] p-2 font-mono">{path}</p>)}
        </details>}
      </CardContent>
    </Card>
  )
}

export const ModelCenterView: React.FC = () => {
  const doctor = useStudioStore((s) => s.doctor)
  const config = useStudioStore((s) => s.config)
  const paths = useStudioStore((s) => s.paths)
  const modelPacks = useStudioStore((s) => s.modelPacks)
  const downloads = useStudioStore((s) => s.downloads)
  const saveConfig = useStudioStore((s) => s.saveConfig)
  const refreshDoctor = useStudioStore((s) => s.refreshDoctor)
  const refreshModels = useStudioStore((s) => s.refreshModels)
  const downloadPack = useStudioStore((s) => s.downloadPack)
  const downloadPackFile = useStudioStore((s) => s.downloadPackFile)
  const cancelDownload = useStudioStore((s) => s.cancelDownload)
  const pushToast = useStudioStore((s) => s.pushToast)

  const initialModelPrefs = useMemo(() => {
    const saved = readLocalJson<{ filter?: PackFilter; onlyMissing?: boolean }>(MODEL_PREFS_KEY, {})
    return {
      filter: saved.filter && VALID_PACK_FILTERS.has(saved.filter) ? saved.filter : 'all',
      onlyMissing: Boolean(saved.onlyMissing)
    }
  }, [])

  const [filter, setFilter] = useState<PackFilter>(initialModelPrefs.filter)
  const [search, setSearch] = useState('')
  const [onlyMissing, setOnlyMissing] = useState(initialModelPrefs.onlyMissing)

  useEffect(() => {
    writeLocalJson(MODEL_PREFS_KEY, { filter, onlyMissing })
  }, [filter, onlyMissing])
  const [refreshing, setRefreshing] = useState(false)
  const [storage, setStorage] = useState<ModelsStorageSummary | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<ModelFileSpec | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [folderPickerOpen, setFolderPickerOpen] = useState(false)
  const isDesktop = isTauriRuntime()
  const [quarkUrl, setQuarkUrl] = useState(DEFAULT_QUARK)
  const [choice, setChoice] = useState<{ pack: ModelPackInfo; file?: ModelFileSpec } | null>(null)
  const [checking, setChecking] = useState(false)
  const [directSource, setDirectSource] = useState('modelscope')
  const requested = choice?.file ? [choice.file] : choice?.pack.files.filter(needsDownload) ?? []

  const [kit, setKit] = useState<KitStatus>()
  const [scanError, setScanError] = useState('')
  const scan = useRef(0)
  const loadKit = React.useCallback(async () => {
    const id = ++scan.current
    setScanError('')
    try {
      const status = await telaApi.getKitStatus()
      if (id !== scan.current) return false
      setKit(status)
      setQuarkUrl(status.quarkUrl || DEFAULT_QUARK)
      if (!status.modelAssets) {
        setScanError('此算力端尚未提供音频与 LLM 模型清单，请更新算力端。')
        return false
      }
      return true
    } catch (err) {
      if (id === scan.current) {
        setKit(undefined)
        setScanError('模型扫描失败，请重试。' + String(err))
      }
      return false
    }
  }, [])
  useEffect(() => {
    setKit(undefined)
    void loadKit()
    return () => { scan.current++ }
  }, [loadKit, config?.comfyuiModelsDir, paths?.modelsDir])

  const chooseSource = async (packId: string, fileId?: string) => {
    setChecking(true)
    try {
      // Also catch files copied into models since the page was opened.
      const pack = (await telaApi.listModelPacks()).find(p => p.id === packId)
      const file = pack?.files.find(f => f.id === fileId)
      if (!pack || (fileId ? !file || file.installed : isCovered(pack))) {
        await handleRefreshAll()
        return
      }
      setDirectSource(config?.downloadMirror || 'modelscope')
      setChoice({ pack, file })
    } catch (err) {
      pushToast('error', String(err))
    } finally {
      setChecking(false)
    }
  }

  const startDirect = async () => {
    if (!choice || checking) return
    setChecking(true)
    try {
      if (directSource !== config?.downloadMirror) {
        await saveConfig({ downloadMirror: directSource }, { skipEngineRestart: true })
      }
      setChoice(null)
      if (choice.file) void downloadPackFile(choice.pack.id, choice.file.id)
      else void downloadPack(choice.pack.id)
    } catch (err) {
      pushToast('error', String(err))
    } finally {
      setChecking(false)
    }
  }

  const loadStorage = async () => {
    try {
      const s = await telaApi.getModelsStorageSummary()
      setStorage(s)
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    void loadStorage()
  }, [modelPacks, config?.comfyuiModelsDir])

  const handleRefreshAll = async () => {
    setRefreshing(true)
    try {
      const [ok] = await Promise.all([loadKit(), refreshDoctor(true), refreshModels(true), loadStorage()])
      if (ok) pushToast('success', '已重新扫描硬件和当前模型库')
    } catch (err) {
      pushToast('error', '扫描未完成，请重试。' + String(err))
    } finally {
      setRefreshing(false)
    }
  }

  const applyLinkedComfyModels = async (dir: string) => {
    try {
      await saveConfig({ comfyuiModelsDir: dir })
      await loadStorage()
      if (await loadKit()) pushToast('success', '已关联共享目录并扫描全部模型类别')
    } catch (err) {
      pushToast('error', `关联外部模型目录失败：${String(err).replace(/^Error:\s*/, '')}`)
    }
  }

  const handleLinkComfyModels = async () => {
    if (!isDesktop) {
      setFolderPickerOpen(true)
      return
    }
    const dir = await telaApi.pickFolder('选择 ComfyUI 或 models 目录（含 text_encoders、clip、llm 等分类）')
    if (!dir) return
    await applyLinkedComfyModels(dir)
  }

  const handleUnlinkComfyModels = async () => {
    try {
      await saveConfig({ comfyuiModelsDir: null })
      await loadStorage()
      if (await loadKit()) pushToast('info', '已取消共享目录关联并重新扫描')
    } catch (err) {
      pushToast('error', `取消关联失败：${String(err).replace(/^Error:\s*/, '')}`)
    }
  }

  const confirmDeleteFile = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      await telaApi.deleteModelFile(deleteTarget.destRel)
      setDeleteTarget(null)
      await Promise.all([refreshModels(), refreshDoctor(), loadStorage()])
      pushToast('info', `已清理本地模型文件：${deleteTarget.label}`)
    } catch (err) {
      pushToast('error', String(err))
    } finally {
      setDeleting(false)
    }
  }

  const vramGb = doctor ? (doctor.vramTotalMb / 1024).toFixed(1) : '--'
  const ramGb = doctor ? (doctor.ramTotalMb / 1024).toFixed(0) : '--'

  const categoryCounts = useMemo(() => {
    const map: Record<string, number> = {}
    for (const p of modelPacks) {
      map[p.category] = (map[p.category] || 0) + 1
    }
    return map
  }, [modelPacks])

  const filteredPacks = useMemo(() => {
    if (filter === 'installed') return []
    const kw = search.trim().toLowerCase()
    return modelPacks.filter((p) => {
      if (filter !== 'all' && p.category !== filter) return false
      if (onlyMissing && isCovered(p)) return false
      if (kw) {
        const hitPack =
          p.title.toLowerCase().includes(kw) ||
          p.subtitle.toLowerCase().includes(kw) ||
          p.badge.toLowerCase().includes(kw) ||
          p.files.some(
            (f) => f.label.toLowerCase().includes(kw) || f.destRel.toLowerCase().includes(kw) || f.reusableName?.toLowerCase().includes(kw)
          )
        if (!hitPack) return false
      }
      return true
    })
  }, [modelPacks, filter, onlyMissing, search])

  const assets = kit?.modelAssets ?? []
  const extra = assets.filter(a => a.category === 'audio' || a.category === 'llm')
  const kw = search.trim().toLowerCase()
  const visibleAssets = extra.filter(a =>
    (filter === 'all' || filter === a.category) && (!onlyMissing || !a.ready) &&
    (!kw || [a.name, a.category, roles[a.kind] ?? '', ...a.files, ...a.missing].some(value => value.toLowerCase().includes(kw))))
  const imageOnly = doctor && creationModelState(doctor.inventory) === 'image'
  const imageReady = imageOnly && doctor.gpuSupported && doctor.hasFfmpeg && doctor.hasTelaBin
  const readinessItems = useMemo(() => {
    const inv = doctor?.inventory
    const missing = inv && kitModels(inv)
    return [
      { label: '视频主模型', ok: Boolean(inv?.hasRef2va || inv?.hasFl2va || inv?.hasFasth3) },
      { label: '文本编码器', ok: Boolean(inv?.hasTextEncoder) },
      { label: '音视频解码', ok: Boolean(inv?.hasVideoVae && inv?.hasAudioVae) },
      { label: '极速加速', ok: Boolean(inv?.defaultRef2vaTurbo || inv?.defaultFl2vaTurbo || inv?.hasPih3) },
      { label: '图片创作', ok: Boolean(missing && (!missing.h3.length || !missing.ideogram.length)) },
      { label: '音频创作', ok: !!(kit?.audio.design && kit.audio.designRuntime || kit?.audio.runtime && kit.audio.ffmpeg && (kit.audio.clone || kit.audio.asr)) },
      { label: 'LLM 推理', ok: !!kit?.llamaReady },
      { label: '高清放大', ok: Boolean(inv?.hasRelayvsr || inv?.hasRelayvsrX4 || inv?.hasSeedvr2) },
      { label: '编辑控图', ok: Boolean(inv?.hasViggleRemake || inv?.hasControlnet) }
    ]
  }, [doctor, kit])

  const inventoryGroups = useMemo(() => {
    const inv = doctor?.inventory
    const found = (category: StudioModelAsset['category']) =>
      [...new Set((kit?.modelAssets ?? []).filter(a => a.category === category && a.ready).flatMap(a => a.files))]
    const extraGroups = [
      { key: 'audio', title: '音频创作', folder: 'audio_models', items: found('audio') },
      { key: 'llm', title: 'LLM 推理', folder: 'llm', items: found('llm') },
      { key: 'rm', title: '角色固定卡 (RefMod)', folder: 'refmods', items: kit?.modelAssets ? found('refmod') : inv?.refmods ?? [] },
      { key: 'other', title: '其他控制模型', folder: 'dials', items: found('other') }
    ]
    if (!inv) return extraGroups
    return [
      { key: 'dit', title: '视频 / 图像主模型', folder: 'diffusion_models', items: inv.diffusionModels },
      { key: 'te', title: '文本编码器', folder: 'text_encoders', items: inv.textEncoders },
      { key: 'vae', title: '音视频与图像解码器', folder: 'vae', items: inv.vaes },
      { key: 'lora', title: '加速与风格 LoRA', folder: 'loras', items: inv.loras },
      { key: 'up', title: '超清与潜空间放大模型', folder: 'upscale_models', items: inv.upscalers },
      { key: 'patch', title: '控图补丁 (ControlNet)', folder: 'model_patches', items: inv.modelPatches || [] },
      ...extraGroups
    ]
  }, [doctor, kit])

  const totalInventoryCount = inventoryGroups.reduce((acc, g) => acc + g.items.length, 0)

  const filterTabs: Array<{ key: PackFilter; label: string; icon: React.ReactNode; count?: number }> = [
    { key: 'all', label: '全部方案', icon: <IconBox className="size-4" />, count: modelPacks.length + extra.length },
    { key: 'core', label: '核心视频', icon: <IconVideo className="size-4" />, count: categoryCounts.core || 0 },
    { key: 'image', label: '图片创作', icon: <IconPhoto className="size-4" />, count: categoryCounts.image || 0 },
    { key: 'audio', label: '音频创作', icon: <IconMicrophone className="size-4" />, count: extra.filter(a => a.category === 'audio').length },
    { key: 'llm', label: 'LLM 推理', icon: <IconMessage className="size-4" />, count: extra.filter(a => a.category === 'llm').length },
    { key: 'turbo', label: '加速蒸馏', icon: <IconBolt className="size-4" />, count: categoryCounts.turbo || 0 },
    { key: 'upscale', label: '高清放大', icon: <IconSparkles className="size-4" />, count: categoryCounts.upscale || 0 },
    { key: 'editing', label: '编辑控图', icon: <IconWand className="size-4" />, count: categoryCounts.editing || 0 },
    { key: 'installed', label: '已就绪权重', icon: <IconDatabase className="size-4" />, count: totalInventoryCount }
  ]

  return (
    <div className="studio-stage-bg flex-1 min-w-0 h-full overflow-y-auto px-8 py-7">
      <div className="mx-auto max-w-[1440px] flex flex-col gap-6">
        {/* 顶栏命令条 */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-foreground">模型中心</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              优先复用当前算力端的模型。不同精度是可选方案，按需下载即可。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={config?.downloadMirror || 'modelscope'}
              onValueChange={async (v) => {
                try {
                  await saveConfig({ downloadMirror: v })
                  pushToast('success', '默认下载源已更新')
                } catch (err) {
                  pushToast('error', `切换下载源失败：${String(err).replace(/^Error:\s*/, '')}`)
                }
              }}
            >
              <SelectTrigger className="w-48 h-9.5 rounded-full bg-[var(--studio-surface)]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="modelscope">国内高速源 (ModelScope)</SelectItem>
                  <SelectItem value="hf-mirror">HF 镜像站 (hf-mirror)</SelectItem>
                  <SelectItem value="huggingface">官方源 (HuggingFace)</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
            {paths?.modelsDir && (
              <Button
                variant="secondary"
                size="pill"
                onClick={() => {
                  if (isDesktop) {
                    void telaApi.openLocalPath(paths.modelsDir)
                  } else {
                    void copyTextToClipboard(paths.modelsDir).then((ok) =>
                      pushToast(ok ? 'success' : 'error', ok ? `已复制模型目录：${paths.modelsDir}` : '复制失败')
                    )
                  }
                }}
              >
                {isDesktop ? <IconFolderOpen data-icon="inline-start" /> : <IconCopy data-icon="inline-start" />}
                {isDesktop ? '打开模型目录' : '复制模型路径'}
              </Button>
            )}
            <Button
              variant="secondary"
              size="pill"
              disabled={refreshing}
              onClick={() => void handleRefreshAll()}
            >
              <IconRefresh data-icon="inline-start" className={cn(refreshing && 'animate-spin')} />
              刷新扫描
            </Button>
          </div>
        </div>

        {/* 紧凑 3 列大厂状态仪表带 */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {/* 1. 算力与推荐档位 */}
          <Card className="flex flex-col justify-between">
            <CardContent className="p-5 flex flex-col gap-3">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-blue-500/12 text-[var(--studio-accent)]">
                    <IconCpu className="size-5.5" />
                  </div>
                  <div className="min-w-0">
                    <div className="truncate text-[15px] font-semibold text-foreground">
                      {doctor?.gpuName || (isDesktop ? '本机显卡检测中' : '云端显卡检测中')}
                    </div>
                    <div className="font-mono text-xs tabular-nums text-muted-foreground mt-0.5">
                      显存 {vramGb} GB · 内存 {ramGb} GB · v{doctor?.telaVersion || '--'}
                    </div>
                  </div>
                </div>
                {doctor && (
                  <Badge variant={doctor.ok || imageReady ? 'success' : 'warning'} className="shrink-0">
                    {doctor.ok ? '就绪' : imageReady ? '生图就绪' : '待补齐'}
                  </Badge>
                )}
              </div>

              {doctor && (
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center gap-2">
                    <Badge variant="accent">{doctor.recommendation.tierLabel}</Badge>
                  </div>
                  <p className="text-xs leading-relaxed text-muted-foreground line-clamp-2">
                    {doctor.recommendation.summary}
                  </p>
                </div>
              )}
            </CardContent>
          </Card>

          {/* 2. 能力就绪清单 & 本地占用 */}
          <Card className="flex flex-col justify-between">
            <CardContent className="p-5 flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-[14.5px] font-semibold text-foreground">
                  <IconDatabase className="size-4.5 text-[var(--studio-accent)]" />
                  生态能力就绪
                </div>
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  本地 {formatBytes(storage?.localBytes || 0)}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {readinessItems.map((it) => (
                  <span
                    key={it.label}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium',
                      it.ok
                        ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'border-[var(--studio-border)] bg-[var(--studio-surface-2)] text-muted-foreground'
                    )}
                  >
                    <span
                      className={cn(
                        'size-1.5 rounded-full',
                        it.ok ? 'bg-emerald-500' : 'bg-muted-foreground/45'
                      )}
                    />
                    {it.label}
                  </span>
                ))}
              </div>
              <div className="text-xs text-muted-foreground">
                已识别可用权重 <span className="font-mono font-semibold text-foreground">{totalInventoryCount}</span> 个
              </div>
            </CardContent>
          </Card>

          {/* 3. ComfyUI / 像素图图零复制复用 */}
          <Card className="flex flex-col justify-between">
            <CardContent className="p-5 flex flex-col justify-between gap-3 h-full">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
                    <IconFolderSymlink className="size-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[14.5px] font-semibold text-foreground">零复制共享模型目录</div>
                    <div className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
                      {config?.comfyuiModelsDir || '未关联外部 ComfyUI / 像素图图目录'}
                    </div>
                  </div>
                </div>
                {config?.comfyuiModelsDir && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button variant="ghost" size="icon-xs" onClick={() => void handleUnlinkComfyModels()}>
                        <IconX />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>取消关联</TooltipContent>
                  </Tooltip>
                )}
              </div>

              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => void telaApi.openExternalUrl(BRAND_CONFIG.pixlab.websiteUrl)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[var(--studio-accent)] hover:underline cursor-pointer truncate"
                >
                  <span>搭配像素图图统一管模型</span>
                  <IconArrowUpRight className="size-3.5 shrink-0" />
                </button>
                <Button
                  size="sm"
                  variant={config?.comfyuiModelsDir ? 'secondary' : 'default'}
                  onClick={() => void handleLinkComfyModels()}
                >
                  {config?.comfyuiModelsDir ? '更换目录' : '关联目录'}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* 硬件警告条（仅异常时显示） */}
        {doctor && doctor.recommendation.warnings.length > 0 && (
          <div className="flex flex-col gap-1.5 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3">
            {doctor.recommendation.warnings.map((w, i) => (
              <div key={i} className="flex items-center gap-2 text-[13px] text-amber-800 dark:text-amber-200">
                <IconAlertTriangle className="size-4 shrink-0" />
                <span>{w}</span>
              </div>
            ))}
          </div>
        )}

        {/* 分类导航胶囊 + 检索工具条 */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--studio-border)] pb-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {filterTabs.map((t) => {
              const active = filter === t.key
              return (
                <button
                  key={t.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFilter(t.key)}
                  className={cn(
                    'inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium transition cursor-pointer',
                    active
                      ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)] shadow-xs'
                      : 'bg-[var(--studio-surface)] border border-[var(--studio-border)] text-muted-foreground hover:text-foreground'
                  )}
                >
                  {t.icon}
                  <span>{t.label}</span>
                  {t.count !== undefined && (
                    <span
                      className={cn(
                        'rounded-full px-1.5 py-0.2 font-mono text-[11px] tabular-nums',
                        active ? 'bg-white/20 text-inherit' : 'bg-[var(--studio-surface-2)] text-muted-foreground'
                      )}
                    >
                      {t.count}
                    </span>
                  )}
                </button>
              )
            })}
          </div>

          {filter !== 'installed' && (
            <div className="flex items-center gap-2">
              <div className="relative w-52">
                <IconSearch className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索模型名或用途…"
                  className="h-9 rounded-full pl-9 pr-8 text-xs"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    <IconX className="size-3.5" />
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setOnlyMissing((v) => !v)}
                className={cn(
                  'h-9 rounded-full border px-3 text-xs font-medium transition cursor-pointer',
                  onlyMissing
                    ? 'border-[var(--studio-accent)] bg-blue-500/10 text-[var(--studio-accent)]'
                    : 'border-[var(--studio-border)] bg-[var(--studio-surface)] text-muted-foreground hover:text-foreground'
                )}
              >
                仅看可补充
              </button>
            </div>
          )}
        </div>

        {scanError && <p role="alert" className="text-sm text-amber-600">{scanError}</p>}
        {/* 视图 A：已就绪权重总表 */}
        {filter === 'installed' ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {inventoryGroups.map((group) => (
              <Card key={group.key}>
                <CardHeader className="pb-3">
                  <div className="flex items-center justify-between">
                    <CardTitle className="text-[15px]">{group.title}</CardTitle>
                    <Badge variant="secondary" className="font-mono tabular-nums">
                      {group.items.length}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="flex flex-col gap-1.5">
                  {group.items.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[var(--studio-border)] py-5 text-center text-xs text-muted-foreground">
                      暂未检测到此类权重
                    </div>
                  ) : (
                    group.items.map((name) => (
                      <div
                        key={name}
                        className="flex items-center justify-between gap-2 rounded-lg bg-[var(--studio-surface-2)]/55 px-3 py-2 text-[13px]"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <IconCheck className="size-3.5 shrink-0 text-emerald-500" />
                          <span className="truncate font-mono text-xs text-foreground" title={name}>
                            {name}
                          </span>
                        </span>
                      </div>
                    ))
                  )}
                </CardContent>
              </Card>
            ))}
          </div>
        ) : !kit && !scanError && (filter === 'audio' || filter === 'llm') ? (
          <p role="status" className="text-sm text-muted-foreground">正在扫描模型目录…</p>
        ) : filteredPacks.length === 0 && visibleAssets.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-[var(--studio-border)] bg-[var(--studio-surface)]/60 py-14 text-center">
            <IconBox className="size-8 text-muted-foreground/60" />
            <div className="text-sm font-medium text-foreground">没有符合筛选条件的模型方案</div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setSearch('')
                setOnlyMissing(false)
                setFilter('all')
              }}
            >
              重置筛选
            </Button>
          </div>
        ) : (
          /* 视图 B：模型方案卡片 */
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {kit && visibleAssets.map(asset => (
              <AssetCard key={[asset.kind, asset.source, asset.name, asset.files[0]].join(':')} asset={asset} kit={kit} />
            ))}
            {filteredPacks.map((pack) => {
              const dl = downloads[pack.id]
              const isDownloading = dl && (dl.status === 'downloading' || dl.status === 'verifying')
              const pct =
                dl && dl.totalBytes > 0
                  ? Math.min(100, Math.round((dl.downloadedBytes / dl.totalBytes) * 100))
                  : 0
              const missingFiles = pack.files.filter(needsDownload)
              const ready = missingFiles.length === 0
              const installedCount = pack.files.length - missingFiles.length
              const missingBytes = missingFiles.reduce((sum, f) => sum + f.bytes, 0)
              const hasFastMirror = pack.files.some((f) => Boolean(f.modelscopeUrl))

              return (
                <Card
                  key={pack.id}
                  className={cn(
                    'flex flex-col justify-between transition-all',
                    pack.recommended && !ready && 'border-[var(--studio-accent)]/60 shadow-sm'
                  )}
                >
                  <CardHeader className="pb-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <CardTitle className="text-[16px]">{pack.title}</CardTitle>
                        <Badge variant="secondary">{pack.badge}</Badge>
                        {pack.recommended && <Badge variant="accent">当前推荐</Badge>}
                        {ready && (
                          <Badge variant="success">
                            <IconCircleCheck className="size-3.5" />
                            {pack.installed ? '已安装' : '当前可用'}
                          </Badge>
                        )}
                      </div>
                      <span className="shrink-0 font-mono text-[13px] font-semibold tabular-nums text-muted-foreground">
                        {ready && !pack.installed ? '无需补充' : formatBytes(pack.totalBytes)}
                      </span>
                    </div>
                    <CardDescription className="text-[13px] leading-relaxed">
                      {ready && !pack.installed
                        ? '已识别同用途模型。下方标注实际文件，如需指定版本可单独下载。'
                        : pack.subtitle}
                    </CardDescription>
                  </CardHeader>

                  <CardContent className="flex flex-col gap-2">
                    <div className="flex flex-col divide-y divide-[var(--studio-border)]/70 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40 overflow-hidden">
                      {pack.files.map((f) => {
                        const isThisFileDownloading = isDownloading && dl?.fileId === f.id
                        return (
                          <div
                            key={f.id}
                            className="group flex items-center justify-between gap-2 px-3.5 py-2.5 text-[13px] hover:bg-[var(--studio-surface-2)]/70 transition-colors"
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <span
                                className={cn(
                                  'size-2 shrink-0 rounded-full',
                                  !needsDownload(f)
                                    ? 'bg-emerald-500'
                                    : isThisFileDownloading
                                      ? 'bg-[var(--studio-accent)] animate-pulse'
                                      : 'bg-muted-foreground/35'
                                )}
                              />
                              <span
                                className={cn(
                                  'min-w-0 truncate font-medium',
                                  !needsDownload(f) ? 'text-foreground' : 'text-muted-foreground'
                                )}
                                title={f.reusableName ? "当前使用 " + f.reusableName + " · 可选版本 " + f.destRel : f.destRel}
                              >
                                {f.label}
                                {f.reusableName && (
                                  <span className="block truncate text-xs text-emerald-700 dark:text-emerald-400">
                                    已复用 · {f.reusableName}
                                  </span>
                                )}
                              </span>
                              {f.installed && f.isExternal && (
                                <span className="shrink-0 rounded bg-emerald-500/12 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300">
                                  复用外部
                                </span>
                              )}
                            </div>

                            <div className="flex shrink-0 items-center gap-1.5">
                              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                                {f.reusableName ? '可选版本' : formatBytes(f.bytes)}
                              </span>
                              {!f.installed && (
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <button
                                      type="button"
                                      disabled={checking || Boolean(isDownloading)}
                                      aria-label={(f.reusableName ? '另选版本 ' : '选择下载源 ') + f.label}
                                      onClick={() => void chooseSource(pack.id, f.id)}
                                      className={cn(
                                        'flex size-6.5 items-center justify-center rounded-md text-muted-foreground transition cursor-pointer',
                                        isDownloading
                                          ? 'opacity-35 cursor-not-allowed'
                                          : 'hover:bg-[var(--studio-surface)] hover:text-[var(--studio-accent)]'
                                      )}
                                    >
                                      <IconDownload className="size-3.5" />
                                    </button>
                                  </TooltipTrigger>
                                  <TooltipContent>{f.reusableName ? '单独获取此版本（可选）' : '选择下载源'}</TooltipContent>
                                </Tooltip>
                              )}
                              {f.installed && f.installedLocation && (
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (isDesktop) {
                                          void telaApi.revealLocalPath(f.installedLocation!).catch(() => {})
                                        } else {
                                          void copyTextToClipboard(f.installedLocation!).then((ok) =>
                                            pushToast(ok ? 'success' : 'error', ok ? '已复制模型文件路径' : '复制失败')
                                          )
                                        }
                                      }}
                                      className="flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-0 transition hover:bg-[var(--studio-surface)] hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100 cursor-pointer"
                                    >
                                      {isDesktop ? <IconFolderOpen className="size-3.5" /> : <IconCopy className="size-3.5" />}
                                    </button>
                                  </TooltipTrigger>
                                  <TooltipContent>{isDesktop ? '在文件夹中定位' : '复制文件路径'}</TooltipContent>
                                </Tooltip>
                              )}
                              {f.installed && !f.isExternal && (
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <button
                                      type="button"
                                      onClick={() => setDeleteTarget(f)}
                                      className="flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-0 transition hover:bg-rose-500/15 hover:text-rose-500 group-hover:opacity-100 focus-visible:opacity-100 cursor-pointer"
                                    >
                                      <IconTrash className="size-3.5" />
                                    </button>
                                  </TooltipTrigger>
                                  <TooltipContent>删除本地权重释放磁盘</TooltipContent>
                                </Tooltip>
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </CardContent>

                  <CardFooter className="flex-col items-stretch gap-2.5 pt-2">
                    {isDownloading ? (
                      <div className="flex flex-col gap-2">
                        <div className="flex items-center justify-between gap-2 text-[13px]">
                          <span className="truncate font-medium text-foreground">
                            {dl.totalFiles > 1 ? `[${dl.fileIndex}/${dl.totalFiles}] ` : ''}
                            {dl.message}
                          </span>
                          <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                            {dl.status === 'verifying'
                              ? 'SHA256 校验中…'
                              : dl.totalBytes > 0
                                ? `${pct}% · ${formatBytes(dl.speedBps)}/s`
                                : '连接中…'}
                          </span>
                        </div>
                        <Progress value={Math.max(4, pct)} />
                        <div className="flex justify-end">
                          <Button variant="ghost" size="sm" onClick={() => void cancelDownload(pack.id)}>
                            <IconPlayerStop data-icon="inline-start" className="text-rose-500" />
                            暂停下载（保留断点）
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-col gap-2">
                        {dl?.status === 'failed' && !pack.installed && (
                          <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-500/8 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                            <span className="flex min-w-0 items-center gap-1.5">
                              <IconAlertTriangle className="size-3.5 shrink-0" />
                              <span className="truncate" title={dl.message}>
                                {dl.message || '下载失败，请检查网络或切换下载源后重试'}
                              </span>
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                void (dl.fileId
                                  ? downloadPackFile(pack.id, dl.fileId)
                                  : downloadPack(pack.id))
                              }
                              className="shrink-0 font-semibold underline hover:opacity-80 cursor-pointer"
                            >
                              重试
                            </button>
                          </div>
                        )}
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
                            <span>最低显存 {pack.minVramGb} GB</span>
                            <span>·</span>
                            <span>
                              就绪 {installedCount}/{pack.files.length}
                            </span>
                            {hasFastMirror && (
                              <>
                                <span>·</span>
                                <span className="text-emerald-600 dark:text-emerald-400">支持国内直连</span>
                              </>
                            )}
                          </div>
                          {ready ? (
                            <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-emerald-600 dark:text-emerald-400">
                              <IconCircleCheck className="size-4.5" />
                              {pack.installed ? '已全部安装' : '已有模型可复用'}
                            </span>
                          ) : (
                            <Button size="pill" disabled={checking} onClick={() => void chooseSource(pack.id)}>
                              <IconDownload data-icon="inline-start" />
                              选择下载源 ({formatBytes(missingBytes)})
                            </Button>
                          )}
                        </div>
                      </div>
                    )}
                  </CardFooter>
                </Card>
              )
            })}
          </div>
        )}
      </div>

      <Dialog open={Boolean(choice)} onOpenChange={v => !v && setChoice(null)}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>选择下载方式</DialogTitle>
            <DialogDescription>
              {choice?.file?.reusableName
                ? '当前已有可用模型，只有指定这个版本时才需要下载。'
                : '已跳过当前可用的文件。按下方路径放入模型目录，再点「刷新扫描」。'}
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-44 overflow-y-auto rounded-xl bg-[var(--studio-surface-2)] px-3 py-2">
            {requested.map(f => (
              <div key={f.id} className="break-all py-1 font-mono text-xs">models/{f.destRel}</div>
            ))}
          </div>
          <div className="rounded-xl border border-[var(--studio-accent)]/40 p-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 font-semibold">夸克网盘 <Badge variant="accent">推荐</Badge></div>
              <Button variant="accent" onClick={() => void telaApi.openExternalUrl(quarkUrl)}>
                打开夸克网盘 <IconArrowUpRight className="size-4" />
              </Button>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">在分享目录中查找所需模型。网盘没有对应版本时，可用下方原始下载源。</p>
          </div>
          <div className="flex items-center justify-between gap-3">
            <Select value={directSource} onValueChange={setDirectSource}>
              <SelectTrigger aria-label="直连下载源" className="flex-1"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="modelscope">国内高速源 (ModelScope)</SelectItem>
                  <SelectItem value="hf-mirror">HF 镜像站 (hf-mirror)</SelectItem>
                  <SelectItem value="huggingface">官方源 (HuggingFace)</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
            <Button variant="secondary" disabled={checking} onClick={() => void startDirect()}>
              直连下载 ({formatBytes(requested.reduce((sum, f) => sum + f.bytes, 0))})
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">直连保留断点续传和备用线路，下载到当前模型目录。</p>
        </DialogContent>
      </Dialog>

      {/* 云端服务器目录选择器 */}
      <ServerFolderDialog
        open={folderPickerOpen}
        onOpenChange={setFolderPickerOpen}
        initialPath={config?.comfyuiModelsDir}
        title="关联服务器模型目录"
        description="选择云端已有的 ComfyUI / 共享模型目录，兼容权重将零复制直接复用"
        onSelect={(dir) => void applyLinkedComfyModels(dir)}
      />

      {/* 安全删除本地权重确认 Dialog */}
      <Dialog open={Boolean(deleteTarget)} onOpenChange={(v) => !v && setDeleteTarget(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>确认删除本地模型文件？</DialogTitle>
            <DialogDescription>
              将从便携模型目录中删除「{deleteTarget?.label}」（约{' '}
              {formatBytes(deleteTarget?.bytes || 0)}），释放磁盘空间。外部关联目录中的文件不会受影响。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setDeleteTarget(null)}>
              取消
            </Button>
            <Button variant="destructive" disabled={deleting} onClick={() => void confirmDeleteFile()}>
              {deleting ? '清理中…' : '确认删除'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
