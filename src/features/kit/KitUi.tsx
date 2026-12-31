// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
import { ComputeButton } from '@/features/kit/ComputeSwitch'
import { kitModels } from './models'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  IconAlertTriangle,
  IconBook2,
  IconCheck,
  IconCloudDownload,
  IconCopy,
  IconExternalLink,
  IconRefresh,
  IconSparkles,
  IconX
} from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { useStudioStore } from '@/stores/useStudioStore'
import {
  buildMediaUrl,
  type ImageRole,
  type ImagePromptContext,
  copyTextToClipboard,
  telaApi,
  type KitStatus,
  type VideoPromptContext,
  type KitTutorial
} from '@/shared/lib/telaBridge'

export const DEFAULT_QUARK = 'https://pan.quark.cn/s/8d8d11832367'

const FALLBACK_TUTORIALS: KitTutorial[] = [
  {
    id: 'feishu',
    title: 'Tela 整合包保姆级图文教程',
    desc: '建议收藏：安装、模型下载、快速创作、导演台、常见问题持续更新。',
    url: 'https://ncn23j3mkzrg.feishu.cn/wiki/UUW8w5whgiMYSTkBz0DcVuQ2nZd',
    tag: '飞书文档'
  },
  {
    id: 'bili-v8',
    title: 'Tela V8 整合包保姆级教程',
    desc: '解压即用完整流程 + 详细教程文档配套讲解。',
    url: 'https://www.bilibili.com/video/BV1D8SszhEyQ/',
    tag: 'B 站视频'
  },
  {
    id: 'bili-3g',
    title: 'Tela 整合包（最低 3G 显卡可用 + Agent Skills）',
    desc: '低显存显卡上手路径，以及用 Agent 操作整合包的 Skills 用法。',
    url: 'https://www.bilibili.com/video/BV1jNC1zUEbT/',
    tag: 'B 站视频'
  },
  {
    id: 'bili-v6',
    title: 'Tela 整合包 V6 版本教程',
    desc: '二采放大、故事板、自动提示词优化 + 最低 3G 显卡可用。',
    url: 'https://www.bilibili.com/video/BV1qtUpzAEwn/',
    tag: 'B 站视频'
  }
]

export function MissingModelsBanner() {
  const onProjects = useStudioStore((s) => s.viewMode === 'home' && s.homeSection === 'projects')
  const goHome = useStudioStore((s) => s.goHome)
  const doctor = useStudioStore((s) => s.doctor)
  const refreshDoctor = useStudioStore((s) => s.refreshDoctor)
  const refreshModels = useStudioStore((s) => s.refreshModels)
  const pushToast = useStudioStore((s) => s.pushToast)
  const [quarkUrl, setQuarkUrl] = useState(DEFAULT_QUARK)
  const [busy, setBusy] = useState(false)
  const [hidden, setHidden] = useState(false)

  useEffect(() => {
    void telaApi
      .getKitStatus()
      .then((s) => {
        if (s?.quarkUrl) setQuarkUrl(s.quarkUrl)
      })
      .catch(() => {})
  }, [])

  const [filter, setFilter] = useState('全部')
  const groups = useMemo(() => {
    if (!doctor) return []
    const files = kitModels(doctor.inventory)
    return [
      { name: 'H3 视频', files: files.video },
      { name: 'H3 图片', files: files.h3 },
      { name: 'Ideogram 4.6', files: files.ideogram }
    ]
  }, [doctor])
  const missing = [...new Set(groups.flatMap(g => g.files))]
  const shown = groups.find(g => g.name === filter)?.files ?? missing
  // The startup guide must not cover creation controls or interrupt a working setup.
  if (hidden || !onProjects || !doctor || !missing.length || groups.some(g => !g.files.length)) return null

  const handleRefresh = async () => {
    setBusy(true)
    try {
      await Promise.all([refreshDoctor(), refreshModels()])
      pushToast('success', '已重新扫描 models 目录')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="pointer-events-none fixed left-1/2 top-16 z-40 w-[min(920px,calc(100vw-32px))] -translate-x-1/2">
      <div className="pointer-events-auto flex flex-col gap-2 rounded-2xl border border-amber-500/40 bg-[var(--studio-surface)] px-4 py-3 text-[13px] shadow-lg backdrop-blur-md">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2.5">
            <IconAlertTriangle className="mt-0.5 size-4.5 shrink-0 text-amber-500" />
            <div className="min-w-0">
              <div className="font-semibold text-foreground">
                按需补充模型 · {missing.length} 个文件可选
              </div>
              <div className="my-2 flex flex-wrap gap-1" aria-label="按用途检查模型">
                {[{ name: '全部', files: missing }, ...groups].map(({ name, files }) => (
                  <button
                    key={name}
                    type="button"
                    aria-pressed={filter === name}
                    onClick={() => setFilter(name)}
                    className="cursor-pointer rounded-md border border-[var(--studio-border)] px-2 py-1 text-xs aria-pressed:border-amber-500 aria-pressed:bg-amber-500/10"
                  >
                    {name} · {files.length ? `缺 ${files.length} 项` : '已齐全'}
                  </button>
                ))}
              </div>
              <div className="max-h-20 overflow-y-auto break-all font-mono text-xs leading-relaxed text-muted-foreground">
                {shown.map(file => <div key={file}>models/{file}</div>)}
                {!shown.length && <span className="text-emerald-500">该用途所需文件已齐全，可直接使用。</span>}
              </div>
            </div>
          </div>
          <button
            type="button"
            title="本次会话不再提示"
            onClick={() => setHidden(true)}
            className="rounded-md p-1 text-muted-foreground hover:bg-[var(--studio-surface-2)] hover:text-foreground cursor-pointer"
          >
            <IconX className="size-4" />
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2 pl-7">
          <Button
            size="xs"
            variant="accent"
            onClick={() => void telaApi.openExternalUrl(quarkUrl)}
          >
            <IconCloudDownload className="size-3.5" />
            夸克网盘下载（推荐）
          </Button>
          <Button size="xs" variant="secondary" onClick={() => void goHome('models')}>
            其他下载源
          </Button>
          <ComputeButton invite />
          <Button size="xs" variant="secondary" disabled={busy} onClick={() => void handleRefresh()}>
            <IconRefresh className={`size-3.5 ${busy ? 'animate-spin' : ''}`} />
            刷新模型
          </Button>
          <span className="text-[11.5px] text-muted-foreground">
            请放入当前算力端的模型目录。已安装的模型无需重复下载。
          </span>
        </div>
      </div>
    </div>
  )
}

export function TutorialsModal({
  open,
  onOpenChange
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [kit, setKit] = useState<KitStatus | null>(null)
  const [loading, setLoading] = useState(false)
  const inventory = useStudioStore((s) => s.doctor?.inventory)
  const files = inventory && kitModels(inventory)

  useEffect(() => {
    if (!open) return
    setLoading(true)
    void telaApi
      .getKitStatus()
      .then((s) => setKit(s))
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onOpenChange(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onOpenChange])

  if (!open) return null
  const tutorials = kit?.tutorials?.length ? kit.tutorials : FALLBACK_TUTORIALS
  const quarkUrl = kit?.quarkUrl || DEFAULT_QUARK

  return createPortal(
    <div
      role="dialog" aria-label="使用教程与资源下载" aria-modal="true"
      className="fixed inset-0 z-[130] flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onOpenChange(false)
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[var(--studio-border)] bg-[var(--studio-surface)] shadow-2xl">
        <div className="flex items-center justify-between gap-3 border-b border-[var(--studio-border)] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex size-9 items-center justify-center rounded-xl bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]">
              <IconBook2 className="size-5" />
            </span>
            <div>
              <div className="text-[15px] font-bold text-foreground">使用教程与资源下载</div>
              <div className="text-xs text-muted-foreground">
                飞书保姆级图文教程 + 3 个 B 站视频 + 夸克网盘模型
              </div>
            </div>
          </div>
          <button
            type="button"
            aria-label="关闭教程"
            onClick={() => onOpenChange(false)}
            className="rounded-lg p-1.5 text-muted-foreground hover:bg-[var(--studio-surface-2)] hover:text-foreground cursor-pointer"
          >
            <IconX className="size-4.5" />
          </button>
        </div>

        <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-5">
          <div className="rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/45 p-4">
            <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-foreground">
              <IconCloudDownload className="size-4.5 text-[var(--studio-accent)]" />
              夸克网盘：模型与完整整合包下载
            </div>
            <div className="break-all text-xs leading-relaxed text-muted-foreground">
              固定分享链接：{quarkUrl}
              <br />
              模型目录与旧整合包保持一致（包根 <span className="font-mono">models\...</span>）。老用户只需覆盖整合包本体文件，模型无需重新下载。
            </div>
            <Button
              size="sm"
              variant="accent"
              className="mt-3"
              onClick={() => void telaApi.openExternalUrl(quarkUrl)}
            >
              <IconExternalLink className="size-3.5" />
              打开夸克网盘
            </Button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {tutorials.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => void telaApi.openExternalUrl(t.url)}
                className="group flex flex-col gap-2 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/35 p-4 text-left transition hover:border-[var(--studio-accent)] hover:bg-[var(--studio-surface-2)]/70 cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="rounded-full bg-[var(--studio-primary)] px-2 py-0.5 text-[11px] font-semibold text-[var(--studio-primary-ink)]">
                    {t.tag || '教程'}
                  </span>
                  <IconExternalLink className="size-4 text-muted-foreground transition group-hover:text-[var(--studio-accent)]" />
                </div>
                <div className="text-sm font-semibold leading-snug text-foreground">{t.title}</div>
                <div className="text-xs leading-relaxed text-muted-foreground">{t.desc}</div>
              </button>
            ))}
          </div>

          <div className="rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/35 px-4 py-3 text-xs text-muted-foreground">
            <div className="mb-1.5 font-semibold text-foreground">当前工作区组件状态</div>
            {loading ? (
              <div>正在检查本地组件…</div>
            ) : (
              <ul className="space-y-1.5">
                {files && [
                  ['H3 视频', files.video], ['H3 图片', files.h3], ['Ideogram 4.6', files.ideogram]
                ].map(([name, list]) => (
                  <li key={String(name)} className="flex items-center gap-2">
                    {list.length ? <IconAlertTriangle className="size-4 text-amber-500" /> : <IconCheck className="size-4 text-emerald-500" />}
                    {name} · {list.length ? `缺 ${list.length} 项` : '模型文件齐全'}
                  </li>
                ))}
                <li className="flex items-center gap-2">
                  {kit?.llamaReady ? (
                    <IconCheck className="size-4 text-emerald-500" />
                  ) : (
                    <IconAlertTriangle className="size-4 text-amber-500" />
                  )}
                  本地提示词 AI 优化
                  {kit?.llamaReady
                    ? `已就绪（${kit.llmModelName || 'models\\llm'}）`
                    : kit?.llamaServerPath
                      ? '请在模型中心关联含 llm 子目录的共享模型库，或将主模型放入包内 models/llm'
                      : '未找到 llama-server，请检查整合包运行组件'}
                </li>
                <li className="flex items-center gap-2">
                  {kit?.audio?.runtime ? (
                    <IconCheck className="size-4 text-emerald-500" />
                  ) : (
                    <IconAlertTriangle className="size-4 text-amber-500" />
                  )}
                  本地音频引擎：
                  {kit?.audio?.runtime
                    ? '已就绪，可在「配音与字幕」中检查所需模型'
                    : '未检测到 tools/audio 下的音频引擎'}
                </li>
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}

const imageRoles = {
  person: '人物外观',
  scene: '场景',
  action: '动作姿态',
  object: '物品'
} as const

// Recover previous choices from an applied H3 prompt, including saved projects.
function previousRole(prompt: string, slot: number): ImageRole | undefined {
  const definition = prompt.split('\n').find(line =>
    line.startsWith('<Subject ') && (line.includes(`from <Picture ${slot}>, used for`) || line.includes(`来自 <Picture ${slot}>，`)))
  if (definition?.includes('为场景参考，')) return 'scene'
  if (definition?.includes('为动作参考，')) return 'action'
  if (definition?.includes('为物品参考，')) return 'object'
  if (definition?.includes('为人物参考，')) return 'person'
  if (definition?.includes('is the setting ')) return 'scene'
  if (definition?.includes('is the movement guide ')) return 'action'
  if (definition?.includes('is the object ')) return 'object'
  if (definition?.includes('is the performer ')) return 'person'
}

const promptLanguageKey = 'studio:prompt-output-language:v1'
function preferredLanguage(): 'zh' | 'en' {
  try { return localStorage.getItem(promptLanguageKey) === 'en' ? 'en' : 'zh' }
  catch { return 'zh' }
}

export function PromptOptimizeButton({
  value,
  onChange,
  video,
  image,
  kind
}: {
  value: string
  video?: VideoPromptContext
  image?: ImagePromptContext
  onChange: (next: string) => void
  kind: 'video' | 'image' | 'ideogram'
}) {
  const isVideo = kind === 'video' && !image
  const inputs = [
    ...(image?.source ? [{ label: '原图', path: image.source }] : []),
    ...(image?.refs ?? []).map((path, i) => ({ label: '参考图 ' + (i + 1), path })),
    ...(image?.mask ? [{ label: image.invert ? '反转蒙版 · 黑色区域可改' : '蒙版', path: image.mask }] : []),
    ...(video?.first ? [{ label: '首帧', path: video.first }] : []),
    ...(video?.last ? [{ label: '尾帧', path: video.last }] : [])
  ]
  const needsSource = image && image.mode !== 'generate' && !image.source
  const [guides, setGuides] = useState(false)
  const pictures = video?.refs.filter(a => a.kind === 'image') ?? []
  const [roles, setRoles] = useState<Record<string, ImageRole | ''>>({})
  const pictureKey = (a: VideoPromptContext['refs'][number]) => `${a.slot}:${a.path}`
  const selectedRole = (a: VideoPromptContext['refs'][number]) =>
    roles[pictureKey(a)] ?? a.role ?? previousRole(value, a.slot) ?? ''
  const numImages = inputs.length + pictures.length
  const h3mode = video?.refs.length ? 'Ref2VA' : video?.first ? (video.last ? 'FL2VA' : 'I2VA') : video?.last ? 'L2VA' : 'T2VA'
  const [open, setOpen] = useState(false)
  const [action, setAction] = useState<'expand' | 'polish' | 'translate'>('expand')
  const [language, setLanguage] = useState<'en' | 'zh'>(preferredLanguage)
  const outputLanguage = action === 'translate' ? 'en' : language
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState('')
  const [error, setError] = useState('')
  const [meta, setMeta] = useState('')
  const [copied, setCopied] = useState(false)
  const requestId = useRef(0)
  const contextKey = JSON.stringify([value, kind, video, image])
  useEffect(() => {
    ++requestId.current
    setBusy(false)
    setResult('')
    setMeta('')
    setError('')
    return () => { ++requestId.current }
  }, [contextKey])
  const [quarkUrl, setQuarkUrl] = useState(DEFAULT_QUARK)

  useEffect(() => {
    if (!open) return
    setResult('')
    setError('')
    setMeta('')
    setCopied(false)
    void telaApi.getKitStatus().then(s => { setQuarkUrl(s.quarkUrl || DEFAULT_QUARK); setGuides(s.h3Guides) }).catch(() => {})
  }, [open])

  const resetResult = () => {
    setResult('')
    setMeta('')
    setError('')
    setCopied(false)
  }

  const run = async () => {
    if (busy) return
    if (needsSource || inputs.some(i => !i.path.trim()) || pictures.some(p => !p.path?.trim())) {
      setError('缺少原始素材或参考图，请重新选择后再优化。')
      return
    }
    if (!value.trim()) {
      setError('请先输入原始提示词')
      return
    }
    const id = ++requestId.current
    setBusy(true)
    resetResult()
    try {
      const resp = await telaApi.optimizePrompt({
        prompt: value.trim(),
        action,
        image,
        video: video && {
          ...video,
          refs: video.refs.map(a => a.kind === 'image' ? { ...a, role: selectedRole(a) || undefined } : a)
        },
        language: outputLanguage,
        kind
      })
      if (id !== requestId.current) return
      if (numImages > 0 && resp.imageCount !== numImages) {
        setError('当前算力端未确认处理全部图片，已丢弃本次结果。请更新算力端，或检查参考图和配套的 mmproj 读图组件。')
        return
      }
      setResult(resp.text)
      const seen = numImages ? '已处理 ' + numImages + ' 张图 · ' : ''
      setMeta(`${seen}${outputLanguage === 'zh' ? '中文' : 'English'} · ${resp.model || '本地模型'} · ${(resp.elapsedMs / 1000).toFixed(1)}s`)
    } catch (err) {
      if (id === requestId.current) setError(String(err).replace(/^Error:\s*/, ''))
    } finally {
      if (id === requestId.current) setBusy(false)
    }
  }

  const copyResult = async () => {
    const ok = await copyTextToClipboard(result)
    setCopied(ok)
  }

  return (
    <>
      <button
        type="button"
        onClick={() => { setLanguage(preferredLanguage()); setAction('expand'); setOpen(true) }}
        className="inline-flex items-center gap-1 rounded-lg border border-[var(--studio-border)] bg-[var(--studio-surface-2)] px-2 py-1 text-[11.5px] font-semibold text-[var(--studio-accent)] transition hover:border-[var(--studio-accent)] hover:bg-[var(--studio-surface-3)] cursor-pointer"
        title={isVideo ? '根据视频模式与已选参考图生成 H3 标准提示词' : '用本地 Qwen 模型扩写 / 润色 / 中译英'}
      >
        <IconSparkles className="size-3.5" />
        AI 优化
      </button>

      {open &&
        createPortal(
          <div
            className="fixed inset-0 z-[140] flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget && !busy) setOpen(false)
            }}
          >
            <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[var(--studio-border)] bg-[var(--studio-surface)] shadow-2xl">
              <div className="flex items-center justify-between gap-3 border-b border-[var(--studio-border)] px-5 py-4">
                <div className="flex items-center gap-2.5">
                  <span className="flex size-9 items-center justify-center rounded-xl bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]">
                    <IconSparkles className="size-5" />
                  </span>
                  <div>
                    <div className="text-[15px] font-bold text-foreground">AI 提示词优化</div>
                    <div className="text-xs text-muted-foreground">
                      {image?.mode === 'dub' ? '视频配音提示词'
                        : image?.mode === 'facefix' ? '脸部修复提示词'
                        : image?.mode === 'inpaint' ? '局部重绘提示词'
                        : kind === 'ideogram'
                        ? 'Ideogram 4.6 图像提示词'
                        : kind === 'image'
                          ? 'H3 静帧图像提示词'
                          : 'H3 标准视频提示词 · ' + h3mode}{' '}
                      · 当前算力端的 Qwen 模型
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setOpen(false)}
                  className="rounded-lg p-1.5 text-muted-foreground hover:bg-[var(--studio-surface-2)] hover:text-foreground disabled:opacity-40 cursor-pointer"
                >
                  <IconX className="size-4.5" />
                </button>
              </div>

              <div className="flex flex-col gap-4 overflow-y-auto p-5">
                <div className="flex flex-col gap-1.5">
                  <div className="text-xs font-semibold text-muted-foreground">原始提示词</div>
                  <div className="max-h-28 overflow-y-auto rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40 px-3.5 py-2.5 text-sm leading-relaxed text-foreground">
                    {value.trim() || <span className="text-muted-foreground">（请先在输入框里写下简单想法）</span>}
                  </div>
                </div>

                {needsSource && <p role="alert" className="text-xs text-amber-600">请先选择要编辑的原始素材，再优化提示词。</p>}
                {inputs.length > 0 && (
                  <div className="rounded-xl bg-[var(--studio-surface-2)] px-3 py-2 text-xs">
                    <div className="mb-2 font-semibold">本次读图 · {inputs.length} 张</div>
                    <div className="flex flex-wrap gap-2">{inputs.map(({ label, path }) => {
                      const clip = /\.(mp4|mov|webm|mkv|avi)$/i.test(path)
                      return <figure key={label} className="flex items-center gap-2 rounded-lg bg-[var(--studio-surface)] p-1.5 pr-3">
                        {clip ? <IconSparkles className="size-4" /> : <img alt={label} src={buildMediaUrl(path)} className="size-12 rounded-md object-contain" />}
                        <figcaption>{clip ? (label === '原图' ? '原视频首帧' : label + '首帧') : label}</figcaption>
                      </figure>
                    })}</div>
                    {image?.mode === 'edit' && <p className="mt-2 text-muted-foreground">只修改你指定的内容，其余部分以原图为准。</p>}
                  </div>
                )}
                {isVideo && (
                  <div className="rounded-xl bg-[var(--studio-surface-2)] px-3 py-2 text-xs leading-relaxed text-muted-foreground">
                    <strong className="text-foreground">
                      {guides ? 'h3-prompt-writing' : '内置 H3 规则'} · {h3mode === 'Ref2VA' ? '全能参考六段式' : '基础三段式'}
                    </strong>
                    {pictures.length > 0 ? (
                      <>
                        <p className="mt-1">人物图只取长相、发型和服装。场景和动作按提示词，也可为其他图片指定用途。</p>
                        <div className="mt-2 grid gap-2 sm:grid-cols-2">
                          {pictures.map(a => (
                            <label key={pictureKey(a)} className="flex items-center gap-2 rounded-lg border border-[var(--studio-border)] bg-[var(--studio-surface)] p-1.5 text-foreground">
                              {a.path && <img src={buildMediaUrl(a.path)} alt="" className="size-10 rounded-md object-contain" />}
                              <span className="font-medium">图 {a.slot}</span>
                              <select
                                aria-label={`图 ${a.slot} 参考用途`}
                                disabled={busy}
                                className="ml-auto rounded-md bg-[var(--studio-surface-2)] px-2 py-1.5"
                                value={selectedRole(a)}
                                onChange={e => {
                                  const role = e.target.value as ImageRole | ''
                                  setRoles(prev => ({ ...prev, [pictureKey(a)]: role }))
                                  setResult('')
                                  setMeta('')
                                  setError('')
                                  setCopied(false)
                                }}
                              >
                                <option value="">自动识别</option>
                                {Object.entries(imageRoles).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                              </select>
                            </label>
                          ))}
                        </div>
                      </>
                    ) : (
                      <p>{numImages ? '首尾帧保留完整构图。只参考人物时请选择「全能参考」。' : '未选参考图。'}</p>
                    )}
                    <p className="mt-1">使用{outputLanguage === 'zh' ? '中文' : '英文'}描述画面，保留对白和画面文字的原语言。H3 字段名和素材编号保持原格式。</p>
                    {video?.refs.some((a) => a.kind !== 'image') && <p>视频和音频仅保留引用编号，不做内容识别。</p>}
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-4">
                  <div className="flex flex-col gap-1.5">
                    <div className="text-xs font-semibold text-muted-foreground">优化方式</div>
                    <div className="flex items-center gap-1 rounded-xl bg-[var(--studio-surface-2)] p-1 text-xs font-semibold">
                      {(
                        [
                          { key: 'expand', label: '扩写' },
                          { key: 'polish', label: '润色' },
                          { key: 'translate', label: '中译英' }
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.key}
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            if (action !== opt.key) resetResult()
                            setAction(opt.key)
                          }}
                          aria-pressed={action === opt.key}
                          className={`rounded-lg px-3 py-1.5 transition cursor-pointer disabled:opacity-50 ${
                            action === opt.key
                              ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]'
                              : 'text-muted-foreground hover:text-foreground'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div role="group" aria-label="输出语言" className="flex flex-col gap-1.5">
                    <div className="text-xs font-semibold text-muted-foreground">输出语言{action === 'translate' && ' · 中译英固定英文'}</div>
                    <div className="flex items-center gap-1 rounded-xl bg-[var(--studio-surface-2)] p-1 text-xs font-semibold">
                      {(
                        [
                          { key: 'zh', label: '中文' },
                          { key: 'en', label: 'English' }
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.key}
                          type="button"
                          disabled={busy || action === 'translate'}
                          aria-pressed={outputLanguage === opt.key}
                          onClick={() => {
                            if (language !== opt.key) resetResult()
                            setLanguage(opt.key)
                            try { localStorage.setItem(promptLanguageKey, opt.key) } catch { /* Session only. */ }
                          }}
                          className={`rounded-lg px-3 py-1.5 transition cursor-pointer disabled:opacity-40 ${
                            outputLanguage === opt.key
                              ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]'
                              : 'text-muted-foreground hover:text-foreground'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <Button size="sm" variant="accent" className="mt-5" disabled={busy || !!needsSource} onClick={() => void run()}>
                    <IconSparkles className="size-4" />
                    {busy ? '生成中…' : '开始优化'}
                  </Button>
                </div>

                {busy && (
                  <div className="rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40 px-4 py-3 text-xs leading-relaxed text-muted-foreground">
                    正在使用 Qwen 生成{outputLanguage === 'zh' ? '中文' : '英文'}提示词…首次加载模型需要一些时间，开始渲染前会自动释放显存。
                  </div>
                )}

                {error && (
                  <div className="flex flex-col gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs leading-relaxed text-rose-600 dark:text-rose-300">
                    <div className="whitespace-pre-wrap break-words">{error}</div>
                    {(error.includes('未找到') || error.includes('模型') || error.includes('llama')) && (
                      <div>
                        <Button
                          size="xs"
                          variant="secondary"
                          onClick={() => void telaApi.openExternalUrl(quarkUrl)}
                        >
                          <IconCloudDownload className="size-3.5" />
                          缺少模型时从夸克网盘下载
                        </Button>
                      </div>
                    )}
                  </div>
                )}

                {result && (
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs font-semibold text-muted-foreground">
                        优化结果（可直接编辑）{meta ? ` · ${meta}` : ''}
                      </div>
                      <button
                        type="button"
                        onClick={() => void copyResult()}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--studio-accent)] hover:underline cursor-pointer"
                      >
                        {copied ? <IconCheck className="size-3.5" /> : <IconCopy className="size-3.5" />}
                        {copied ? '已复制' : '复制'}
                      </button>
                    </div>
                    <textarea
                      value={result}
                      onChange={(e) => setResult(e.target.value)}
                      rows={8}
                      className="w-full resize-y rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/45 px-3.5 py-3 text-sm leading-relaxed text-foreground outline-none focus:border-[var(--studio-accent)]"
                    />
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <Button size="sm" variant="secondary" onClick={() => setResult('')} disabled={!result}>
                        清空
                      </Button>
                      {!isVideo && <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          onChange(value.trim() ? `${value.trim()}\n${result}` : result)
                          setOpen(false)
                        }}
                      >
                        追加到原提示词
                      </Button>}
                      <Button
                        size="sm"
                        variant="accent"
                        onClick={() => {
                          onChange(result)
                          setOpen(false)
                        }}
                      >
                        替换原提示词
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  )
}
