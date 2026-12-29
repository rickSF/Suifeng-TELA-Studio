import { useCallback, useEffect, useState } from 'react'
import {
  IconFileMusic,
  IconMicrophone,
  IconMovie,
  IconRefresh,
  IconSubtitles,
  IconX
} from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { useStudioStore, type HomeSection } from '@/stores/useStudioStore'
import {
  buildMediaUrl,
  isTauriRuntime,
  telaApi,
  type KitStatus,
  type MvRequest,
  type StudioMediaResult
} from '@/shared/lib/telaBridge'
import type { GenerationRecord } from '@/shared/types/director'
import { cn } from '@/lib/utils'

type Action = StudioMediaResult['action']
const audioModes = ['clone', 'asr'] as const
type Asset = { path: string; label: string }
const references = [
  { key: 'reference', title: '主体', hint: '人物外观或物品特征' },
  { key: 'sceneReference', title: '场景', hint: '环境、布局和光线' },
  { key: 'actionReference', title: '动作', hint: '姿势和肢体动作' }
] as const
type ReferenceKey = (typeof references)[number]['key']

const modes = {
  clone: { title: '音色配音', icon: IconMicrophone, submit: '生成配音', format: 'WAV' },
  asr: { title: '语音转字幕', icon: IconSubtitles, submit: '识别语音', format: 'TXT' },
  mv: { title: 'AI 导演 MV', icon: IconMovie, submit: '生成分镜并进入导演台', format: 'MP4' }
}
const panel = 'rounded-2xl border border-[var(--studio-border)] bg-[var(--studio-surface)] p-5'
const field =
  'w-full min-w-0 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)] px-3 py-2 text-sm'
const basename = (path: string) => path.split(/[\\/]/).pop() || path
const message = (err: unknown) => String(err).replace(/^Error:\s*/, '')

function ResultPreview({
  result,
  reuse,
  busy
}: {
  result: StudioMediaResult
  busy: boolean
  reuse: (action: 'asr' | 'mv') => void
}) {
  const pushToast = useStudioStore((s) => s.pushToast)
  const reveal = (path: string) =>
    void telaApi.revealProjectFile(path).catch((err) => pushToast('error', message(err)))
  const verb = isTauriRuntime() ? '定位 ' : '下载 '
  return (
    <section className={cn(panel, 'space-y-4')}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">
          {result.action === 'mv' ? '已导出的 MV' : modes[result.action].title + '结果'}
        </h2>
        <span className="text-xs text-muted-foreground">
          {new Date(result.createdAt).toLocaleString()}
        </span>
      </div>
      {result.action === 'clone' && (
        <audio controls className="w-full" src={buildMediaUrl(result.file)} />
      )}
      {result.action === 'mv' && (
        <video
          controls
          className="max-h-72 w-full rounded-xl bg-black"
          src={buildMediaUrl(result.file)}
        />
      )}
      <p className="max-h-48 select-text overflow-auto whitespace-pre-wrap break-words text-sm leading-relaxed">
        {result.text}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" onClick={() => reveal(result.file)}>
          {verb}
          {modes[result.action].format}
        </Button>
        {result.subtitle && (
          <Button variant="secondary" size="sm" onClick={() => reveal(result.subtitle!)}>
            {verb}SRT
          </Button>
        )}
        {result.action === 'clone' && (
          <>
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => reuse('asr')}>
              转字幕
            </Button>
            <Button variant="accent" size="sm" disabled={busy} onClick={() => reuse('mv')}>
              用作 MV 音轨
            </Button>
          </>
        )}
      </div>
    </section>
  )
}

export function StudioMediaView({ section }: { section: HomeSection }) {
  const pushToast = useStudioStore((s) => s.pushToast)
  const setHomeSection = useStudioStore((s) => s.setHomeSection)
  const [audioMode, setAudioMode] = useState<(typeof audioModes)[number]>('clone')
  const active = section === 'audio' || section === 'mv'
  const mode: Action = section === 'mv' ? 'mv' : audioMode
  const [kit, setKit] = useState<KitStatus>()
  const [sources, setSources] = useState<Partial<Record<Action, Asset>>>({})
  const [idea, setIdea] = useState('')
  const [title, setTitle] = useState('')
  const [images, setImages] = useState<Partial<Record<ReferenceKey, Asset>>>({})
  const hasImages = references.some(({ key }) => images[key])
  const setImage = (key: ReferenceKey, asset?: Asset) =>
    setImages(prev => ({ ...prev, [key]: asset }))
  const [duration, setDuration] = useState(0)
  const [autoRender, setAutoRender] = useState(false)
  const [pace, setPace] = useState(6)
  const videoReady = useStudioStore((s) => !!s.doctor?.inventory.videoReady)
  const estimate = duration > 0 ? Math.min(120, Math.max(2, Math.round(duration / pace))) : 0
  const [layout, setLayout] = useState<MvRequest['layout']>('16:9')
  const [text, setText] = useState('')
  const [recent, setRecent] = useState<GenerationRecord[]>([])
  const [results, setResults] = useState<StudioMediaResult[]>([])
  const [selected, setSelected] = useState('')
  const [failure, setFailure] = useState<{ mode: Action; message: string }>()
  const error = failure?.mode === mode ? failure.message : ''
  const setError = useCallback((message: string) => setFailure({ mode, message }), [mode])
  const [busy, setBusy] = useState<'import' | Action>()
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    if (busy !== 'mv') return
    const start = Date.now()
    const timer = window.setInterval(
      () => setElapsed(Math.floor((Date.now() - start) / 1000)),
      1000
    )
    return () => window.clearInterval(timer)
  }, [busy])
  const refresh = useCallback(async () => {
    try {
      const [status, saved, history] = await Promise.all([
        telaApi.getKitStatus(),
        telaApi.listStudioMedia(),
        telaApi.listGenerationHistory({ status: 'succeeded', limit: 50 })
      ])
      setKit(status)
      setRecent(history.items.filter((item) => item.outputRelPath))
      setResults(saved.filter((item) => Object.prototype.hasOwnProperty.call(modes, item.action)))
    } catch (err) {
      setError(message(err))
    }
  }, [setError])
  useEffect(() => {
    if (active) void refresh()
  }, [active, refresh])
  if (!active) return null

  const source = sources[mode]
  const exports = results.filter((r) => (r.action === 'mv') === (mode === 'mv'))
  const result = exports.find((r) => r.file === selected) ?? exports[0]
  const voices = results.filter((r) => r.action === 'clone')
  const useVoice = (voice: StudioMediaResult, next: 'asr' | 'mv') => {
    if (busy) return
    setSources((prev) => ({
      ...prev,
      [next]: { path: voice.file, label: '配音 · ' + voice.text.slice(0, 36) }
    }))
    if (next === 'mv') {
      setIdea((prev) => (prev.trim() ? prev : voice.text.slice(0, 800)))
      setDuration(0)
      if (section !== 'mv') setHomeSection('mv')
    } else {
      setAudioMode('asr')
    }
    setError('')
  }
  const audio = kit?.audio
  const needsLlm = mode === 'mv' && !kit?.llamaReady
  const needsVision = mode === 'mv' && hasImages && !!kit && !kit.llmMmprojPath
  const missing =
    mode === 'clone' && !audio?.clone
      ? 'tts/IndexTTS2.5-GGUF'
      : mode === 'asr' && !audio?.asr
        ? 'Qwen3-ASR-1.7B-GGUF'
        : ''
  const noAlign = mode === 'asr' && !audio?.align
  const engineError = !audio?.ffmpeg
    ? '缺少 FFmpeg 或 FFprobe，请重新解压完整整合包。'
    : mode !== 'mv' && !audio.runtime
      ? '未找到 tools/audio 音频引擎，请重新解压完整整合包。'
      : ''
  const available = recent.filter((item) => item.mediaKind === (mode === 'mv' ? 'image' : 'video'))
  const choose = (asset: Asset, key?: ReferenceKey) => {
    if (key) setImage(key, asset)
    else {
      if (mode === 'mv') setDuration(0)
      setSources((prev) => ({ ...prev, [mode]: asset }))
    }
  }
  const pick = async (kind: 'audio' | 'video' | 'image', key?: ReferenceKey) => {
    setError('')
    setBusy('import')
    try {
      const [file] = await telaApi.pickMediaFiles(kind, false)
      if (file)
        choose(
          { path: await telaApi.stageQuickInput(file), label: basename(file) },
          key
        )
    } catch (err) {
      setError(message(err))
    } finally {
      setBusy(undefined)
    }
  }
  const run = async () => {
    if (!source || busy) return
    setElapsed(0)
    setBusy(mode)
    setError('')
    try {
      if (mode === 'mv') {
        const project = await telaApi.createMvProject({
          source: source.path,
          layout,
          pace,
          idea: idea.trim(),
          title: title.trim(),
          reference: images.reference?.path,
          sceneReference: images.sceneReference?.path,
          actionReference: images.actionReference?.path
        })
        const studio = useStudioStore.getState()
        await studio.refreshProjects()
        const current = useStudioStore.getState()
        if (current.viewMode !== 'home' || current.homeSection !== 'mv') {
          pushToast('success', '分镜已保存，请从全部项目打开「' + project.title + '」')
          return
        }
        await studio.openProject(project.id)
        if (useStudioStore.getState().activeProject?.id !== project.id) return
        pushToast('success', '已创建 ' + project.shots.length + ' 个分镜，原始音轨已放入时间轴')
        if (autoRender && videoReady) await studio.runBatch(project.shots.map((s) => s.id))
        return
      }
      const saved = await telaApi.runStudioMedia({
        action: mode,
        source: source.path,
        text: mode === 'clone' ? text.trim() : undefined
      })
      setSelected(saved.file)
      setResults((prev) => [saved, ...prev.filter((item) => item.file !== saved.file)])
      pushToast('success', modes[mode].title + '已完成')
      await refresh()
    } catch (err) {
      setError(message(err))
    } finally {
      setBusy(undefined)
    }
  }
  return (
    <div key={section} className="min-w-0 flex-1 overflow-y-auto p-6">
      <div className="mx-auto max-w-[1340px] space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {mode === 'mv' ? (
            <h1 className="flex items-center gap-2 text-lg font-semibold">
              <IconMovie className="size-5" />
              {modes.mv.title}
            </h1>
          ) : (
            <div className="flex gap-1 rounded-2xl bg-[var(--studio-surface-2)] p-1">
              {audioModes.map((key) => {
                const Icon = modes[key].icon
                return (
                  <button
                    key={key}
                    disabled={!!busy}
                    aria-pressed={mode === key}
                    onClick={() => {
                      setAudioMode(key)
                      setError('')
                    }}
                    className={cn(
                      'flex cursor-pointer items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold',
                      mode === key
                        ? 'bg-[var(--studio-surface)] shadow-sm'
                        : 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    <Icon className="size-4" />
                    {modes[key].title}
                  </button>
                )
              })}
            </div>
          )}
          <Button
            variant="secondary"
            size="sm"
            disabled={!!busy}
            onClick={() => {
              setError('')
              void refresh()
              void useStudioStore.getState().refreshDoctor()
            }}
          >
            <IconRefresh className="size-4" />
            重新检测
          </Button>
        </div>
        <div className="grid items-start gap-5 lg:grid-cols-[1.2fr_1fr]">
          <section className={cn(panel, 'min-w-0 space-y-5')}>
            {kit && (engineError || missing || noAlign || needsLlm || needsVision) && (
              <div className="space-y-2 rounded-xl bg-amber-500/10 p-3 text-sm">
                {engineError ? (
                  <p>{engineError}</p>
                ) : (
                  <>
                    {needsLlm && (
                      <p>
                        AI 分镜需要本地提示词模型，请将 GGUF 主模型放入 <code>models/llm</code>{' '}
                        后重新检测。
                      </p>
                    )}
                    {needsVision && (
                      <p>读取参考图需要匹配的 mmproj 文件。请放入 <code>models/llm</code> 后重新检测。</p>
                    )}
                    {missing && (
                      <p>
                        缺少模型，请放入{' '}
                        <code className="break-all">models/audio_models/{missing}</code>{' '}
                        后重新检测。
                      </p>
                    )}
                    {noAlign && (
                      <p>
                        生成 SRT 需补充{' '}
                        <code className="break-all">
                          models/audio_models/Qwen3-ForcedAligner-0.6B-GGUF
                        </code>
                        。仅安装识别模型可导出 TXT。
                      </p>
                    )}
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        void telaApi
                          .openExternalUrl(kit.quarkUrl)
                          .catch((e) => setError(message(e)))
                      }
                    >
                      夸克网盘下载模型
                    </Button>
                  </>
                )}
              </div>
            )}
            <fieldset disabled={!!busy} className="min-w-0 space-y-3">
              <legend className="font-semibold">
                {mode === 'clone' ? '参考人声' : mode === 'mv' ? 'MV 音轨' : '待识别素材'}
              </legend>
              <p className="text-sm leading-relaxed text-muted-foreground">
                {mode === 'clone'
                  ? '使用本人或已获授权的清晰单人录音，最多取前 30 秒。'
                  : mode === 'mv'
                    ? '选择 1 秒至 10 分钟的歌曲或配乐，生成的 MV 会保留原声。做旁白短片时也可选用配音。'
                    : '从音频或视频的第一条音轨提取人声，保存识别文本和可用字幕。'}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" onClick={() => void pick('audio')}>
                  <IconFileMusic className="size-4" />
                  选择音频
                </Button>
                {mode !== 'mv' && (
                  <Button variant="secondary" onClick={() => void pick('video')}>
                    选择视频
                  </Button>
                )}
              </div>
              {mode === 'mv' && voices.length > 0 && (
                <select
                  className={field}
                  aria-label="从配音结果选择音轨"
                  value=""
                  onChange={(e) => {
                    const voice = voices.find((r) => r.file === e.target.value)
                    if (voice) useVoice(voice, 'mv')
                  }}
                >
                  <option value="" disabled>
                    从配音结果选择音轨
                  </option>
                  {voices.map((voice) => (
                    <option key={voice.file} value={voice.file}>
                      {voice.text.slice(0, 36)} · {new Date(voice.createdAt).toLocaleString()}
                    </option>
                  ))}
                </select>
              )}
              {source && (
                <div className="space-y-2 rounded-xl bg-[var(--studio-surface-2)] p-3">
                  <div className="truncate text-sm font-medium" title={source.path}>
                    {source.label}
                  </div>
                  <audio
                    className="h-10 w-full"
                    controls
                    preload="metadata"
                    key={mode + source.path}
                    onLoadedMetadata={(e) => {
                      if (mode === 'mv' && Number.isFinite(e.currentTarget.duration))
                        setDuration(e.currentTarget.duration)
                    }}
                    src={buildMediaUrl(source.path)}
                  />
                </div>
              )}
              {mode === 'mv' && (
                <>
                  <div className="space-y-2 pt-2">
                    <label htmlFor="mv-idea" className="font-semibold">
                      画面构想
                    </label>
                    <textarea
                      id="mv-idea"
                      className={cn(field, 'mt-2 min-h-28 resize-y leading-relaxed')}
                      placeholder="写下主角、故事和画面风格。例如，清晨一艘红纸船穿过芦苇，沿水面漂向远处灯塔，柔和的胶片色调。"
                      value={idea}
                      maxLength={800}
                      onChange={(e) => setIdea(e.target.value)}
                    />
                    <input
                      className={field}
                      aria-label="项目名称"
                      placeholder="项目名称（留空由分镜命名）"
                      value={title}
                      maxLength={60}
                      onChange={(e) => setTitle(e.target.value)}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <label className="text-sm font-medium">
                      画幅
                      <select
                        className={cn(field, 'mt-1.5')}
                        value={layout}
                        onChange={(e) => setLayout(e.target.value as MvRequest['layout'])}
                      >
                        <option value="16:9">横屏 16:9</option>
                        <option value="9:16">竖屏 9:16</option>
                        <option value="1:1">方形 1:1</option>
                      </select>
                    </label>
                    <label className="text-sm font-medium">
                      剪辑节奏
                      <select
                        className={cn(field, 'mt-1.5')}
                        value={pace}
                        onChange={(e) => setPace(Number(e.target.value))}
                      >
                        <option value={2}>快切 · 约 2 秒</option>
                        <option value={4}>明快 · 约 4 秒</option>
                        <option value={6}>叙事 · 约 6 秒</option>
                        <option value={8}>舒缓 · 约 8 秒</option>
                      </select>
                    </label>
                  </div>
                  <section className="space-y-2">
                    <h3 className="text-sm font-semibold">参考图（可选）</h3>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      人物图只取长相、发型和服装。场景和动作按画面构想，留白的部分可用下方图片补充。
                    </p>
                    <div className="grid gap-2 sm:grid-cols-3">
                      {references.map(({ key, title, hint }) => {
                        const image = images[key]
                        return (
                          <div key={key} className="flex min-w-0 flex-col gap-2 rounded-xl border border-[var(--studio-border)] p-2.5">
                            <div className="flex items-center justify-between text-sm font-semibold">
                              {title}
                              {image && (
                                <button aria-label={`移除${title}参考图`} onClick={() => setImage(key)}>
                                  <IconX className="size-4" />
                                </button>
                              )}
                            </div>
                            <p className="text-xs text-muted-foreground">{hint}</p>
                            {image && (
                              <img alt={title + '参考'} title={image.label} src={buildMediaUrl(image.path)}
                                className="h-20 w-full rounded-md bg-[var(--studio-surface-2)] object-contain" />
                            )}
                            <Button variant="secondary" size="sm" onClick={() => void pick('image', key)}>
                              {image ? '更换' : '添加'}{title}图
                            </Button>
                            {available.length > 0 && (
                              <select
                                aria-label={`从历史选择${title}图`}
                                className="w-full rounded-lg bg-[var(--studio-surface-2)] p-1.5 text-xs"
                                value=""
                                onChange={e => {
                                  const path = available.find(r => r.id === e.target.value)?.outputRelPath
                                  if (path) setImage(key, { path, label: basename(path) })
                                }}
                              >
                                <option value="" disabled>从历史选择</option>
                                {available.map(item => (
                                  <option key={item.id} value={item.id}>
                                    {basename(item.outputRelPath!)} · {item.prompt.slice(0, 32)}
                                  </option>
                                ))}
                              </select>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </section>
                  <div className="space-y-2 rounded-xl bg-[var(--studio-surface-2)] p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-sm font-semibold">
                      <span>
                        {estimate ? '预计 ' + estimate + ' 镜' : '自动安排分镜'}
                        {duration > 0 ? ' · ' + duration.toFixed(1) + ' 秒' : ''}
                      </span>
                      <span className="text-xs font-normal text-muted-foreground">
                        {hasImages ? 'H3 全能参考 · 每镜引用' : 'H3 文生视频'} · 24 fps
                      </span>
                    </div>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {hasImages
                        ? '本地 AI 按用途读图，再按 H3 六段格式逐镜引用。请先试拍一镜，核对外观、场景和动作。'
                        : '本地 AI 按 H3 三段格式编写分镜。'}
                      按音量变化调整切点，保留原声，最多 120 镜。
                    </p>
                    <label className="flex cursor-pointer items-center gap-2 pt-1 text-sm">
                      <input
                        type="checkbox"
                        checked={autoRender && videoReady}
                        disabled={!videoReady}
                        onChange={(e) => setAutoRender(e.target.checked)}
                      />
                      分镜完成后立即逐镜生成
                    </label>
                    {!videoReady ? (
                      <p className="text-xs leading-relaxed text-amber-600">
                        可先生成分镜。渲染前请到模型中心补齐 H3 视频模型。
                      </p>
                    ) : (
                      autoRender && (
                        <p className="text-xs text-amber-600">
                          所有镜头将依次使用本机显卡。长音轨建议先审分镜，试拍一镜。
                        </p>
                      )
                    )}
                  </div>
                </>
              )}
              {mode !== 'mv' && available.length > 0 && (
                <select
                  className={field}
                  aria-label="从生成历史选择"
                  value=""
                  onChange={(e) => {
                    const item = available.find((r) => r.id === e.target.value)
                    if (item?.outputRelPath)
                      choose(
                        {
                          path: item.outputRelPath,
                          label: basename(item.outputRelPath) + ' · ' + item.prompt.slice(0, 32)
                        }
                      )
                  }}
                >
                  <option value="" disabled>
                    从生成历史选择视频
                  </option>
                  {available.map((item) => (
                    <option key={item.id} value={item.id}>
                      {basename(item.outputRelPath!)} · {item.prompt.slice(0, 32)}
                    </option>
                  ))}
                </select>
              )}
              {mode === 'clone' && (
                <>
                  <div className="flex justify-between pt-2">
                    <label className="font-semibold" htmlFor="voice-script">
                      配音文案
                    </label>
                    <span className="text-sm text-muted-foreground">{text.length} / 1000</span>
                  </div>
                  <textarea
                    id="voice-script"
                    className={cn(field, 'min-h-40 resize-y leading-relaxed')}
                    placeholder="输入要朗读的文字，用标点控制停顿…"
                    maxLength={1000}
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                  />
                </>
              )}
            </fieldset>
            {error && (
              <p role="alert" className="select-text break-words text-sm text-red-500">
                {error}
              </p>
            )}
            <div className="flex gap-3">
              <Button
                variant="accent"
                className="flex-1"
                disabled={
                  !!busy ||
                  !kit ||
                  !!engineError ||
                  !!missing ||
                  !source ||
                  (mode === 'clone' && !text.trim()) ||
                  (mode === 'mv' && (needsLlm || needsVision || !idea.trim()))
                }
                onClick={() => void run()}
              >
                {busy === 'import'
                  ? '正在导入…'
                  : busy && busy !== mode
                    ? modes[busy].title + '处理中…'
                    : busy === 'mv'
                      ? '正在分析音轨并编写分镜 · ' + elapsed + ' 秒'
                      : busy
                        ? '正在处理，请稍候…'
                        : mode === 'mv' && autoRender && videoReady
                          ? '创建项目并逐镜生成'
                          : modes[mode].submit}
              </Button>
              {busy === mode && (
                <Button
                  variant="secondary"
                  onClick={() => void telaApi.cancelRenderJobs().catch((e) => setError(message(e)))}
                >
                  停止
                </Button>
              )}
            </div>
          </section>
          <aside className="min-w-0 space-y-4">
            {result && (
              <ResultPreview
                busy={!!busy}
                result={result}
                reuse={(next) => useVoice(result, next)}
              />
            )}
            {mode === 'mv' && (
              <section className={cn(panel, 'space-y-3')}>
                <h2 className="font-semibold">MV 项目</h2>
                <p className="text-sm leading-relaxed text-muted-foreground">
                  分镜会保存为独立项目。可在导演台继续编辑、逐镜生成并导出 MP4。
                </p>
                <Button variant="secondary" size="sm" onClick={() => setHomeSection('projects')}>
                  查看全部项目
                </Button>
              </section>
            )}
            {(mode !== 'mv' || exports.length > 0) && (
              <section className={cn(panel, 'space-y-3')}>
                <h2 className="font-semibold">{mode === 'mv' ? '以往导出的 MV' : '最近导出'}</h2>
                {!exports.length ? (
                  <p className="text-sm leading-relaxed text-muted-foreground">
                    配音和字幕保存在 outputs/studio 目录。
                  </p>
                ) : (
                  <div className="max-h-72 space-y-1 overflow-y-auto">
                    {exports.map((item) => (
                      <button
                        key={item.file}
                        onClick={() => setSelected(item.file)}
                        className={cn(
                          'flex w-full cursor-pointer items-center gap-3 rounded-lg p-2 text-left text-sm hover:bg-[var(--studio-surface-2)]',
                          result?.file === item.file && 'bg-[var(--studio-surface-2)]'
                        )}
                      >
                        <span className="w-12 shrink-0 text-xs font-semibold">
                          {modes[item.action].format}
                        </span>
                        <span className="flex-1 truncate">{item.text}</span>
                        <span className="text-xs text-muted-foreground">
                          {new Date(item.createdAt).toLocaleTimeString()}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </section>
            )}
          </aside>
        </div>
      </div>
    </div>
  )
}
