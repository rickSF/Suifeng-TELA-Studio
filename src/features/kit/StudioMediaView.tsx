import { useCallback, useEffect, useState } from 'react'
import {
  IconArrowDown,
  IconArrowUp,
  IconFileMusic,
  IconMicrophone,
  IconMovie,
  IconRefresh,
  IconSubtitles,
  IconX
} from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { useStudioStore } from '@/stores/useStudioStore'
import {
  buildMediaUrl,
  isTauriRuntime,
  telaApi,
  type KitStatus,
  type StudioMediaRequest,
  type StudioMediaResult
} from '@/shared/lib/telaBridge'
import type { GenerationRecord } from '@/shared/types/director'
import { cn } from '@/lib/utils'

type Action = StudioMediaRequest['action']
type Asset = { path: string; label: string }
const modes = {
  clone: { title: '音色配音', icon: IconMicrophone, submit: '生成配音', format: 'WAV' },
  asr: { title: '语音转字幕', icon: IconSubtitles, submit: '识别语音', format: 'TXT' },
  mv: { title: 'MV 合成', icon: IconMovie, submit: '导出 MV', format: 'MP4' }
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
        <h2 className="font-semibold">{modes[result.action].title}结果</h2>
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

export function StudioMediaView({ active }: { active: boolean }) {
  const pushToast = useStudioStore((s) => s.pushToast)
  const [mode, setMode] = useState<Action>('clone')
  const [kit, setKit] = useState<KitStatus>()
  const [sources, setSources] = useState<Partial<Record<Action, Asset>>>({})
  const [clips, setClips] = useState<Asset[]>([])
  const [layout, setLayout] = useState<StudioMediaRequest['layout']>('16:9')
  const [text, setText] = useState('')
  const [recent, setRecent] = useState<GenerationRecord[]>([])
  const [results, setResults] = useState<StudioMediaResult[]>([])
  const [selected, setSelected] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'import' | Action>()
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
  }, [])
  useEffect(() => {
    if (active) void refresh()
  }, [active, refresh])
  if (!active) return null

  const source = sources[mode]
  const result = results.find((r) => r.file === selected) ?? results[0]
  const audio = kit?.audio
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
  const available = recent.filter((item) => mode === 'mv' || item.mediaKind === 'video')
  const choose = (asset: Asset, visual: boolean) => {
    if (visual) {
      if (clips.length >= 32) return setError('最多可添加 32 个画面')
      setClips((prev) => [...prev, asset])
    } else setSources((prev) => ({ ...prev, [mode]: asset }))
  }
  const pick = async (kind: 'audio' | 'video' | 'visual') => {
    setError('')
    setBusy('import')
    try {
      const files = await telaApi.pickMediaFiles(kind, kind === 'visual')
      if (kind === 'visual' && clips.length + files.length > 32)
        throw new Error('最多可添加 32 个画面')
      for (const file of files)
        choose(
          { path: await telaApi.stageQuickInput(file), label: basename(file) },
          kind === 'visual'
        )
    } catch (err) {
      setError(message(err))
    } finally {
      setBusy(undefined)
    }
  }
  const move = (index: number, delta: number) => {
    const next = [...clips]
    const [item] = next.splice(index, 1)
    next.splice(index + delta, 0, item)
    setClips(next)
  }
  const run = async () => {
    if (!source || busy) return
    setBusy(mode)
    setError('')
    try {
      const saved = await telaApi.runStudioMedia({
        action: mode,
        source: source.path,
        ...(mode === 'clone'
          ? { text: text.trim() }
          : mode === 'mv'
            ? { clips: clips.map((c) => c.path), layout }
            : {})
      })
      setSelected(saved.file)
      setResults((prev) => [saved, ...prev.filter((item) => item.file !== saved.file)])
      pushToast('success', modes[mode].title + '已完成')
      await refresh()
      if (mode === 'mv') void useStudioStore.getState().refreshHistoryCount()
    } catch (err) {
      setError(message(err))
    } finally {
      setBusy(undefined)
    }
  }
  return (
    <div className="min-w-0 flex-1 overflow-y-auto p-6">
      <div className="mx-auto max-w-[1340px] space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex gap-1 rounded-2xl bg-[var(--studio-surface-2)] p-1">
            {(Object.keys(modes) as Action[]).map((key) => {
              const Icon = modes[key].icon
              return (
                <button
                  key={key}
                  disabled={!!busy}
                  aria-pressed={mode === key}
                  onClick={() => {
                    setMode(key)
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
          <Button
            variant="secondary"
            size="sm"
            disabled={!!busy}
            onClick={() => {
              setError('')
              void refresh()
            }}
          >
            <IconRefresh className="size-4" />
            重新检测
          </Button>
        </div>
        <div className="grid items-start gap-5 lg:grid-cols-[1.2fr_1fr]">
          <section className={cn(panel, 'min-w-0 space-y-5')}>
            {kit && (engineError || missing || noAlign) && (
              <div className="space-y-2 rounded-xl bg-amber-500/10 p-3 text-sm">
                {engineError ? (
                  <p>{engineError}</p>
                ) : (
                  <>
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
                    ? '导入音频，或在配音结果中选择「用作 MV 音轨」。'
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
              {source && (
                <div className="space-y-2 rounded-xl bg-[var(--studio-surface-2)] p-3">
                  <div className="truncate text-sm font-medium" title={source.path}>
                    {source.label}
                  </div>
                  <audio
                    className="h-10 w-full"
                    controls
                    preload="metadata"
                    src={buildMediaUrl(source.path)}
                  />
                </div>
              )}
              {mode === 'mv' && (
                <>
                  <h2 className="pt-2 font-semibold">
                    画面顺序{' '}
                    <span className="text-sm text-muted-foreground">{clips.length} / 32</span>
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    按音轨时长均分，每个片段循环或裁短。保留完整画面，原视频静音。
                  </p>
                  <div className="flex flex-wrap items-center gap-3">
                    <Button variant="secondary" onClick={() => void pick('visual')}>
                      添加图片或视频
                    </Button>
                    <select
                      aria-label="画幅"
                      className={cn(field, 'w-auto')}
                      value={layout}
                      onChange={(e) => setLayout(e.target.value as StudioMediaRequest['layout'])}
                    >
                      <option value="16:9">横屏 16:9</option>
                      <option value="9:16">竖屏 9:16</option>
                      <option value="1:1">方形 1:1</option>
                    </select>
                  </div>
                </>
              )}
              {available.length > 0 && (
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
                        },
                        mode === 'mv'
                      )
                  }}
                >
                  <option value="" disabled>
                    {mode === 'mv' ? '从生成历史添加画面' : '从生成历史选择视频'}
                  </option>
                  {available.map((item) => (
                    <option key={item.id} value={item.id}>
                      {basename(item.outputRelPath!)} · {item.prompt.slice(0, 32)}
                    </option>
                  ))}
                </select>
              )}
              {mode === 'mv' &&
                clips.map((clip, i) => (
                  <div
                    key={i}
                    className="flex items-center gap-2 rounded-lg bg-[var(--studio-surface-2)] p-2 text-sm"
                  >
                    <span className="text-muted-foreground">{i + 1}</span>
                    <span title={clip.path} className="flex-1 truncate">
                      {clip.label}
                    </span>
                    <button
                      aria-label="上移"
                      className="p-1 disabled:opacity-30"
                      disabled={i === 0}
                      onClick={() => move(i, -1)}
                    >
                      <IconArrowUp className="size-4" />
                    </button>
                    <button
                      aria-label="下移"
                      className="p-1 disabled:opacity-30"
                      disabled={i === clips.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      <IconArrowDown className="size-4" />
                    </button>
                    <button
                      aria-label="移除"
                      className="p-1"
                      onClick={() => setClips(clips.filter((_, j) => i !== j))}
                    >
                      <IconX className="size-4" />
                    </button>
                  </div>
                ))}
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
                  (mode === 'mv' && !clips.length)
                }
                onClick={() => void run()}
              >
                {busy === 'import' ? '正在导入…' : busy ? '正在处理，请稍候…' : modes[mode].submit}
              </Button>
              {busy && busy !== 'import' && (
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
                reuse={(next) => {
                  if (busy) return
                  setSources((prev) => ({
                    ...prev,
                    [next]: { path: result.file, label: '配音 · ' + result.text.slice(0, 36) }
                  }))
                  setMode(next)
                  setError('')
                }}
              />
            )}
            <section className={cn(panel, 'space-y-3')}>
              <h2 className="font-semibold">最近导出</h2>
              {!results.length ? (
                <p className="text-sm leading-relaxed text-muted-foreground">
                  完成后可在这里试听配音、查看字幕或播放 MV。文件保存在整合包的 outputs/studio
                  目录。
                </p>
              ) : (
                <div className="max-h-72 space-y-1 overflow-y-auto">
                  {results.map((item) => (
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
          </aside>
        </div>
      </div>
    </div>
  )
}
