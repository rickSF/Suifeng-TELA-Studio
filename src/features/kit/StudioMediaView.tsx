import { useCallback, useEffect, useRef, useState } from 'react'
import {
  IconFileMusic,
  IconMicrophone,
  IconWaveSine,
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
  type StudioMediaResult,
  type StudioVoiceModel,
  type StudioVoiceOptions
} from '@/shared/lib/telaBridge'
import type { GenerationRecord } from '@/shared/types/director'
import { cn } from '@/lib/utils'

type Action = StudioMediaResult['action']
const audioModes = ['clone', 'design', 'asr'] as const
type Asset = { path: string; label: string }
const references = [
  { key: 'reference', title: '主体', hint: '人物外观或物品特征' },
  { key: 'sceneReference', title: '场景', hint: '环境、布局和光线' },
  { key: 'actionReference', title: '动作', hint: '姿势和肢体动作' }
] as const
type ReferenceKey = (typeof references)[number]['key']

const modes = {
  clone: { title: '音色配音', icon: IconMicrophone, submit: '生成配音', format: 'WAV' },
  design: { title: '音色设计', icon: IconWaveSine, submit: '生成试听', format: 'WAV' },
  asr: { title: '语音转字幕', icon: IconSubtitles, submit: '识别语音', format: 'TXT' },
  mv: { title: 'AI 导演 MV', icon: IconMovie, submit: '生成分镜并进入导演台', format: 'MP4' }
}
const panel = 'rounded-2xl border border-[var(--studio-border)] bg-[var(--studio-surface)] p-5'
const field =
  'w-full min-w-0 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)] px-3 py-2 text-sm'
const basename = (path: string) => path.split(/[\\/]/).pop() || path
const message = (err: unknown) => String(err).replace(/^Error:\s*/, '')

type Clip = { start: number; end: number }
const languages: Record<string, string> = { zh: '中文', en: '英语', ja: '日语', es: '西班牙语', ar: '阿拉伯语' }
const emotions = ['快乐', '愤怒', '悲伤', '恐惧', '厌恶', '忧郁', '惊讶', '平静']
const singleEmotion = (index: number) => emotions.map((_, i) => i === index ? 1 : 0)
const seconds = (value: number) => Math.round(value * 1000) / 1000

function ReferenceClip({ source, clip, onChange }: {
  source: Asset
  clip?: Clip
  onChange?: (clip?: Clip) => void
}) {
  const player = useRef<HTMLMediaElement | null>(null)
  const [duration, setDuration] = useState(0)
  const [listening, setListening] = useState(false)
  const [error, setError] = useState(false)
  const { start, end } = clip ?? { start: 0, end: Math.min(duration, 30) }
  const stop = () => {
    player.current?.pause()
    setListening(false)
  }
  const edit = (edge: keyof Clip, value: number) => {
    if (!duration || !Number.isFinite(value)) return
    stop()
    const pos = Math.max(0, Math.min(duration, seconds(value)))
    const next = edge === 'start'
      ? { start: pos, end: Math.min(pos + 30, end <= pos ? duration : end) }
      : { start: Math.max(0, pos - 30, start >= pos ? 0 : start), end: pos }
    if (next.start < next.end) onChange?.({ start: seconds(next.start), end: seconds(next.end) })
  }
  const listen = () => {
    if (listening) return stop()
    const media = player.current
    if (!media) return
    media.currentTime = start
    setListening(true)
    void media.play().catch(() => setListening(false))
  }
  const props = {
    src: buildMediaUrl(source.path),
    controls: true,
    preload: 'metadata',
    ref: (media: HTMLMediaElement | null) => { player.current = media },
    onLoadedMetadata: () => {
      const value = player.current?.duration
      if (value && Number.isFinite(value)) setDuration(seconds(value))
    },
    onTimeUpdate: () => {
      if (listening && player.current && player.current.currentTime >= end) stop()
    },
    onPause: () => setListening(false),
    onError: () => setError(true)
  }
  return (
    <div className="space-y-3">
      {/\.(mp4|mov|webm|avi|mkv)$/i.test(source.path)
        ? <video {...props} playsInline className="max-h-52 w-full rounded-lg bg-black" />
        : <audio {...props} className="h-10 w-full" />}
      {error && <p className="text-xs text-amber-600">当前播放器无法预览此格式。可换用 WAV 或 MP4，或继续提取音轨。</p>}
      {onChange && duration > 0 && (
        <>
          <div className="grid grid-cols-2 gap-3">
            {(['start', 'end'] as const).map((edge) => (
              <div key={edge} className="space-y-1.5">
                <label className="text-sm">
                  {edge === 'start' ? '开始时间' : '结束时间'}（秒）
                  <input type="number" min={0} max={duration} step={0.01}
                    className={cn(field, 'mt-1')}
                    value={edge === 'start' ? start : end}
                    onChange={(e) => edit(edge, e.target.valueAsNumber)} />
                </label>
                <Button size="sm" variant="secondary" onClick={() => edit(edge, player.current?.currentTime ?? 0)}>
                  {edge === 'start' ? '从当前位置开始' : '到当前位置结束'}
                </Button>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" onClick={listen}>{listening ? '停止试听' : '试听选段'}</Button>
            <Button size="sm" variant="secondary" disabled={!clip} onClick={() => { stop(); onChange() }}>重置</Button>
            <span className="text-xs text-muted-foreground">已选 {seconds(end - start)} 秒，最长 30 秒</span>
          </div>
        </>
      )}
    </div>
  )
}

function VoiceControls({ model, value, update, transcribe }: {
  model: StudioVoiceModel
  value: StudioVoiceOptions
  update: (options: StudioVoiceOptions) => void
  transcribe?: () => void
}) {
  const supports = (key: string) => model.options.includes(key)
  const allowStyle = (model.family === 'cosyvoice3' && supports('instruct')) ||
    (model.family === 'voxcpm2' && (supports('reference_text') || supports('ultimate_clone')))
  const vector = value.emotionVector
  const mode = vector ? 'vector' : value.emotionText !== undefined ? 'text' : 'default'
  return (
    <>
      {(model.referenceRequired || supports('reference_text')) && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-sm font-medium" htmlFor="reference-script">
              参考片段原文{model.referenceRequired ? '（必填）' : '（选填）'}
            </label>
            {transcribe && <Button size="sm" variant="secondary" disabled={!!value.referenceText?.trim()} onClick={transcribe}>识别选段原文</Button>}
          </div>
          <textarea id="reference-script" className={field} maxLength={1000}
            placeholder="只填写所选片段中实际说出的话" value={value.referenceText ?? ''}
            onChange={(e) => update({ referenceText: e.target.value })} />
        </div>
      )}
      {supports('language') && model.languages.length > 0 && (
        <label className="block text-sm font-medium">
          配音语言
          <select className={cn(field, 'mt-1')} value={value.language ?? 'auto'} onChange={(e) => update({ language: e.target.value })}>
            <option value="auto">自动识别</option>
            {model.languages.filter((lang) => lang !== 'auto').map((lang) => <option key={lang} value={lang}>{languages[lang] ?? lang}</option>)}
          </select>
        </label>
      )}
      {allowStyle && (
        <label className="block text-sm font-medium">
          风格说明（选填）
          <input className={cn(field, 'mt-1')} placeholder="轻声讲述，语速稍慢" value={value.style ?? ''}
            maxLength={model.family === 'voxcpm2' ? 100 : 200} onChange={(e) => update({ style: e.target.value })} />
        </label>
      )}
      {(supports('emotion_vector') || supports('emotion_text')) && (
        <label className="block text-sm font-medium">
          配音情绪
          <select className={cn(field, 'mt-1')} value={mode} onChange={(e) => update({
            emotionVector: e.target.value === 'vector' ? singleEmotion(7) : undefined,
            emotionText: e.target.value === 'text' ? '' : undefined,
            emotionAlpha: undefined,
            randomEmotion: undefined
          })}>
            <option value="default">跟随参考人声</option>
            {supports('emotion_text') && <option value="text">文字描述</option>}
            {supports('emotion_vector') && <option value="vector">选择和混合情绪</option>}
          </select>
        </label>
      )}
      {mode === 'text' && (
        <input className={field} aria-label="情绪描述" maxLength={200} placeholder="例如，重逢时的惊喜和感动"
          value={value.emotionText} onChange={(e) => update({ emotionText: e.target.value })} />
      )}
      {vector && (
        <div className="space-y-3 rounded-xl bg-[var(--studio-surface-2)] p-3">
          <div className="flex flex-wrap gap-1.5">
            {emotions.map((name, i) => (
              <Button key={name} variant={vector[i] === 1 ? 'accent' : 'secondary'} size="sm"
                onClick={() => update({ emotionVector: singleEmotion(i) })}>{name}</Button>
            ))}
          </div>
          <details className="text-xs">
            <summary className="cursor-pointer">混合比例 · 合计 {Math.round(vector.reduce((a, b) => a + b, 0) * 100)}%</summary>
            <div className="mt-2 grid grid-cols-2 gap-3">
              {emotions.map((name, index) => (
                <label key={name}>{name} {Math.round(vector[index] * 100)}%
                  <input type="range" className="block w-full" min={0} max={1} step={0.01}
                    value={vector[index]} onChange={(e) => update({
                      emotionVector: vector.map((v, i) => i === index ? e.target.valueAsNumber : v)
                    })} />
                </label>
              ))}
            </div>
          </details>
        </div>
      )}
      {mode !== 'default' && supports('emotion_alpha') && (
        <label className="block text-sm">
          情绪强度 {Math.round((value.emotionAlpha ?? 1) * 100)}%
          <input className="mt-1 block w-full" type="range" min={0} max={1} step={0.01} value={value.emotionAlpha ?? 1}
            onChange={(e) => update({ emotionAlpha: e.target.valueAsNumber })} />
        </label>
      )}
      {mode !== 'default' && supports('use_random_emotion') && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={value.randomEmotion ?? false} onChange={(e) => update({ randomEmotion: e.target.checked })} />
          随机变化情绪表达
        </label>
      )}
      {(supports('duration_scale') || supports('seed')) && (
        <details className="space-y-3 text-sm">
          <summary className="cursor-pointer font-medium">更多配音设置</summary>
          {supports('duration_scale') && (
            <label className="block">
              时长倍率 {(value.durationScale ?? 1).toFixed(2)}×
              <input className="mt-1 block w-full" type="range" min={0.5} max={2} step={0.05}
                value={value.durationScale ?? 1} onChange={(e) => update({ durationScale: e.target.valueAsNumber })} />
              <span className="text-xs text-muted-foreground">小于 1 加快语速，大于 1 放慢语速</span>
            </label>
          )}
          {supports('seed') && (
            <label className="block">
              随机种子
              <input type="number" min={0} max={4294967295} step={1} value={value.seed ?? ''}
                placeholder="留空使用模型默认值" className={cn(field, 'mt-1')}
                onChange={(e) => update({ seed: e.target.value === '' ? undefined : e.target.valueAsNumber })} />
            </label>
          )}
        </details>
      )}
    </>
  )
}

function ResultPreview({
  result,
  reuse,
  busy
}: {
  result: StudioMediaResult
  busy: boolean
  reuse: (action: 'clone' | 'asr' | 'mv') => void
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
      {(result.action === 'clone' || result.action === 'design') && (
        <audio controls className="w-full" src={buildMediaUrl(result.file)} />
      )}
      {result.action === 'design' && result.instruction && <p className="break-words text-xs leading-5 text-muted-foreground">
        {result.instruction}{result.seed != null && ' · 种子 ' + result.seed}
      </p>}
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
        {(result.action === 'clone' || result.action === 'design') && (
          <>
            {result.action === 'design' && <Button variant="secondary" size="sm" disabled={busy} onClick={() => reuse('clone')}>使用此音色配音</Button>}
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
  const sharedDir = useStudioStore(s => s.config?.comfyuiModelsDir)
  const seq = useRef(0)
  const [instruction, setInstruction] = useState('成年女性，嗓音温暖清晰，语速舒缓，像在讲述一段旅行见闻。')
  const [sample, setSample] = useState('清晨的第一班列车已经到站，带上行李，我们一起出发吧。')
  const [seed, setSeed] = useState('42')
  const seedError = !/^[0-9]{1,10}$/.test(seed) || Number(seed) > 4294967295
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
  const [clip, setClip] = useState<Clip>()
  const [voice, setVoice] = useState<StudioVoiceOptions>({})
  const updateVoice = (options: StudioVoiceOptions) => setVoice((prev) => ({ ...prev, ...options }))
  const updateClip = (next?: Clip) => {
    setClip(next)
    updateVoice({ referenceText: undefined })
  }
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
    const id = ++seq.current
    const report = (err: unknown) => { if (seq.current === id) setError(message(err)) }
    await Promise.all([
      telaApi.getKitStatus().then(status => {
        if (seq.current === id) setKit(status)
      }).catch(err => {
        if (seq.current === id) setKit(undefined)
        report(err)
      }),
      telaApi.listStudioMedia().then(saved => {
        if (seq.current === id) setResults(saved.filter(item => Object.prototype.hasOwnProperty.call(modes, item.action)))
      }).catch(report),
      telaApi.listGenerationHistory({ status: 'succeeded', limit: 50 }).then(history => {
        if (seq.current === id) setRecent(history.items.filter(item => item.outputRelPath))
      }).catch(report)
    ])
  }, [setError])
  useEffect(() => {
    if (active) {
      setKit(undefined)
      void refresh()
    }
    return () => { seq.current++ }
  }, [active, refresh, sharedDir])
  if (!active) return null

  const source = sources[mode]
  const exports = results.filter((r) => (r.action === 'mv') === (mode === 'mv'))
  const result = exports.find((r) => r.file === selected) ?? exports[0]
  const voices = results.filter((r) => r.action === 'clone' || r.action === 'design')
  const useVoice = (voice: StudioMediaResult, next: 'clone' | 'asr' | 'mv') => {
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
      if (next === 'clone') {
        setClip(undefined)
        updateVoice({ referenceText: voice.text })
      }
      setAudioMode(next)
    }
    setError('')
  }
  const audio = kit?.audio
  const models = audio?.cloneModels
  const model = voice.model ? models?.find((m) => m.id === voice.model) : models?.[0]
  const audioDir = mode === 'design' ? audio?.designDir : mode === 'clone' && model === models?.[0] ? audio?.cloneDir : mode === 'asr' ? audio?.asrDir : undefined
  const emotionWeight = voice.emotionVector?.reduce((sum, weight) => sum + weight, 0)
  const voiceError = mode !== 'clone' || !audio?.clone ? ''
    : !model && (models || voice.model || clip) ? '当前算力端不支持已选模型或选段，请重新选择配音模型或重置设置。'
    : model?.referenceRequired && !voice.referenceText?.trim() ? '所选模型需要参考片段的原文。'
    : voice.seed !== undefined && (!Number.isInteger(voice.seed) || voice.seed < 0 || voice.seed > 4294967295)
      ? '随机种子需要填写 0 至 4294967295 的整数，或留空。'
    : voice.emotionText !== undefined && !voice.emotionText.trim() ? '请描述配音情绪，或选择跟随参考人声。'
    : emotionWeight !== undefined && (emotionWeight <= 0 || emotionWeight > 1.000001)
      ? '请调整混合比例，情绪合计需要大于 0% 且不超过 100%。' : ''
  const needsLlm = mode === 'mv' && !kit?.llamaReady
  const needsVision = mode === 'mv' && hasImages && !!kit && !kit.llmMmprojPath
  const missing = mode === 'design' && !audio?.design ? 'tts/breeze-tts-2' :
    mode === 'clone' && !audio?.clone
      ? 'tts/IndexTTS2.5-GGUF'
      : mode === 'asr' && !audio?.asr
        ? 'Qwen3-ASR-1.7B-GGUF'
        : ''
  const noAlign = mode === 'asr' && !audio?.align
  const engineError = mode === 'design'
    ? !audio?.designRuntime ? '当前算力端缺少 Breeze TTS 2 运行环境。请安装语音工作台或补齐 tools/breeze，然后重新检测。' : ''
    : !audio?.ffmpeg
    ? '缺少 FFmpeg 或 FFprobe，请重新解压完整整合包。'
    : mode !== 'mv' && !audio.runtime
      ? '未找到 tools/audio 音频引擎，请重新解压完整整合包。'
      : ''
  const available = recent.filter((item) => item.mediaKind === (mode === 'mv' ? 'image' : 'video'))
  const choose = (asset: Asset, key?: ReferenceKey) => {
    if (key) setImage(key, asset)
    else {
      if (mode === 'mv') setDuration(0)
      if (mode === 'clone') updateClip()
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
  const run = async (transcribe = false) => {
    if (busy || (!transcribe && voiceError)) return
    if (mode === 'design' && (transcribe || !instruction.trim() || !sample.trim() || seedError || !audio?.design || !audio.designRuntime)) return
    if (mode !== 'design' && !source) return
    setElapsed(0)
    setBusy(transcribe ? 'asr' : mode)
    setError('')
    try {
      if (mode === 'mv') {
        const project = await telaApi.createMvProject({
          source: source!.path,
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
      const saved = await telaApi.runStudioMedia(mode === 'design' ? {
        action: 'design', source: '', instruction: instruction.trim(), text: sample.trim(), seed: Number(seed)
      } : {
        action: transcribe ? 'asr' : mode,
        source: source!.path,
        clipStart: mode === 'clone' && model ? clip?.start ?? 0 : undefined,
        clipEnd: mode === 'clone' && model ? clip?.end : undefined,
        voice: mode === 'clone' && model && !transcribe ? { ...voice, model: model.id } : undefined,
        text: mode === 'clone' && !transcribe ? text.trim() : undefined
      })
      if (transcribe) updateVoice({ referenceText: saved.text })
      setSelected(saved.file)
      setResults((prev) => [saved, ...prev.filter((item) => item.file !== saved.file)])
      pushToast('success', transcribe ? '已识别选段，请核对参考原文' : modes[mode].title + '已完成')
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
            <div className="flex flex-wrap gap-1 rounded-2xl bg-[var(--studio-surface-2)] p-1">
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
            {audioDir && !engineError && (
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer text-emerald-600 dark:text-emerald-400">
                  {mode === 'design' ? '已找到 Breeze TTS 2' : mode === 'clone' ? '已找到配音模型' : noAlign ? 'Qwen3 识别模型已就绪' : 'Qwen3 识别和字幕对齐模型已就绪'} · 查看目录
                </summary>
                <p className="mt-2 break-all">{audioDir}</p>
                {mode === 'asr' && audio?.alignDir && <p className="mt-1 break-all">{audio.alignDir}</p>}
              </details>
            )}
            {kit && (engineError || missing || noAlign || needsLlm || needsVision) && (
              <div className="space-y-2 rounded-xl bg-amber-500/10 p-3 text-sm">
                {engineError ? (
                  <p>{engineError}</p>
                ) : (
                  <>
                    {needsLlm && (
                      <p>
                        {kit.llamaServerPath
                          ? 'AI 分镜需要 GGUF 主模型。请在模型中心关联含 llm 子目录的共享模型库，或将主模型放入包内 models/llm 后重新检测。'
                          : '未找到 llama-server，请检查整合包运行组件。'}
                      </p>
                    )}
                    {needsVision && (
                      <p>请将匹配的 mmproj 读图模型放在当前主模型所在的目录后重新检测。<code className="break-all">{kit.llmDir}</code></p>
                    )}
                    {missing && (
                      <p>
                        未找到{mode === 'design' ? '音色设计' : mode === 'clone' ? '配音' : '语音识别'}模型。请在「模型中心」关联包含
                        <code className="break-all"> audio_models/{missing} </code>
                        的共享模型目录，或把 GGUF 放入包内对应目录后点「重新检测」。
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
                    {(missing || noAlign || needsLlm) && (
                      <Button size="sm" className="mr-2" onClick={() => setHomeSection('models')}>去模型中心关联</Button>
                    )}
                    {mode !== 'design' && <Button
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        void telaApi
                          .openExternalUrl(kit.quarkUrl)
                          .catch((e) => setError(message(e)))
                      }
                    >
                      夸克网盘下载模型
                    </Button>}
                  </>
                )}
              </div>
            )}
            <fieldset disabled={!!busy} className="min-w-0 space-y-3">
              {mode === 'design' ? (
                <div className="space-y-4">
                  <div>
                    <h2 className="font-semibold">Breeze TTS 2 · 音色设计</h2>
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">用文字描述想要的声音，无需上传参考录音。模型与生成音频仅限研究或非商业用途。</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {[
                      ['自然旁白', '成年女性，嗓音温暖清晰，语速舒缓，像在讲述一段旅行见闻。'],
                      ['清亮讲解', '成年女性，音色清亮，咬字利落，语速稍快，像在耐心讲解一个新发现。'],
                      ['纪录片解说', '成年男性，中低音，声音沉稳厚实，语速稍慢，句尾收得轻，停顿自然。']
                    ].map(([label, prompt]) => <Button type="button" key={label} variant="secondary" size="sm"
                      aria-pressed={prompt === instruction} onClick={() => setInstruction(prompt)}>{label}</Button>)}
                  </div>
                  <label className="block text-sm font-semibold">音色描述
                    <textarea value={instruction} maxLength={500} onChange={e => setInstruction(e.target.value)}
                      placeholder="描述音高、音质、语速、口音和表达方式" className={cn(field, 'mt-2 min-h-24 resize-y font-normal')} />
                  </label>
                  <label className="block text-sm font-semibold">试听文案
                    <textarea value={sample} maxLength={200} onChange={e => setSample(e.target.value)}
                      placeholder="建议先写一段约 3 至 10 秒的短句" className={cn(field, 'mt-2 min-h-28 resize-y font-normal')} />
                  </label>
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="text-sm font-semibold">随机种子
                      <input className={cn(field, 'mt-1 block w-44 font-normal')} inputMode="numeric" value={seed}
                        onChange={e => setSeed(e.target.value)} maxLength={10} aria-invalid={seedError} />
                    </label>
                    <Button type="button" size="sm" variant="secondary" onClick={() => setSeed(String(Math.floor(Math.random() * 4294967296)))}>换一个种子</Button>
                  </div>
                  <p className={cn('text-xs', seedError ? 'text-amber-600' : 'text-muted-foreground')}>{seedError
                    ? '请输入 0 至 4294967295 之间的整数。'
                    : '建议先试听 3 至 10 秒。满意后点「使用此音色配音」，继续创作长文案。'}</p>
                </div>
              ) : <>
              <legend className="font-semibold">
                {mode === 'clone' ? '参考人声' : mode === 'mv' ? 'MV 音轨' : '待识别素材'}
              </legend>
              <p className="text-sm leading-relaxed text-muted-foreground">
                {mode === 'clone'
                  ? model ? '使用本人或已获授权的清晰单人录音。默认取前 30 秒，可试听并更换选段。' : '使用本人或已获授权的清晰单人录音，最多取前 30 秒。'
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
                  {mode === 'clone' ? (
                    <ReferenceClip key={source.path} source={source} clip={clip} onChange={model ? updateClip : undefined} />
                  ) : (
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
                  )}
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
                  {!!models?.length && (
                    <label className="block text-sm font-medium">
                      配音模型
                      <select className={cn(field, 'mt-1')} value={model?.id ?? ''}
                        onChange={(e) => {
                          const next = models.find((m) => m.id === e.target.value)
                          const keep = next?.referenceRequired || next?.options.includes('reference_text')
                          setVoice({ model: e.target.value, referenceText: keep ? voice.referenceText : undefined })
                        }}>
                        {!model && <option disabled value="">请重新选择配音模型</option>}
                        {models.map((m) => <option key={m.id} value={m.id}>{m.id}</option>)}
                      </select>
                    </label>
                  )}
                  {model && (
                    <VoiceControls model={model} value={voice} update={(options) => updateVoice({ ...options, model: model.id })}
                      transcribe={source && audio?.asr && !engineError ? () => void run(true) : undefined} />
                  )}
                  {!model && (voice.model || clip) && (
                    <Button size="sm" variant="secondary" onClick={() => { setVoice({}); setClip(undefined) }}>重置配音设置</Button>
                  )}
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
              </>}
            </fieldset>
            {voiceError && <p role="alert" className="text-sm text-amber-600">{voiceError}</p>}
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
                  (mode === 'design' ? seedError || !instruction.trim() || !sample.trim() : !source) ||
                  (mode === 'clone' && (!text.trim() || !!voiceError)) ||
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
              {(busy === mode || (mode === 'clone' && busy === 'asr')) && (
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
