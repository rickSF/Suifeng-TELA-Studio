import { magiProfiles } from './magiProfiles'
import { ArrowLeftRight, RotateCcw } from 'lucide-react'
import { magiDefaults, type MagiSettings } from './magi2'
import { Input } from '@/components/ui/input'

const sizes = [[896,512],[512,896],[640,640],[640,368],[368,640],[1280,720],[720,1280]]
export function parameterError(s: MagiSettings) {
  if (![s.width, s.height].every(x => Number.isInteger(x) && x >= 192 && x <= 1280 && x % 16 === 0) ||
      s.width * s.height > 1280 * 720) return '宽高为 192–1280 内的 16 倍数，总像素不能超过 1280×720。'
  if (!Number.isInteger(s.seconds) || s.seconds < 1 || s.seconds > 10) return '时长可填 1–10 秒的整数。'
  if (!Number.isInteger(s.steps) || s.steps < 1 || s.steps > 32) return '采样步数可填 1–32 的整数。'
  if (![s.shift, s.audioShift].every(x => x >= 0.1 && x <= 20)) return '偏移系数范围为 0.1–20。'
  return ''
}

export function MagiParameters({ value: s, change, locked }: {
  value: MagiSettings; change: (next: MagiSettings) => void; locked: boolean
}) {
  const update = (patch: Partial<MagiSettings>) => change({ ...s, ...patch })
  const field = (key: 'width'|'height'|'seconds'|'shift'|'audioShift', label: string, min: number, max: number, step = 1) =>
    <label className="grid gap-1.5">{label}
      <Input type="number" required min={min} max={max} step={step} value={s[key] || ''}
        onChange={e => update({ [key]: Number(e.target.value) })} />
    </label>
  return <fieldset disabled={locked} className="grid min-w-0 gap-3 text-sm">
    <div className="flex items-center justify-between">
      <strong>输出尺寸</strong>
      <button type="button" onClick={() => change(magiDefaults)} className="flex items-center gap-1 text-xs text-[var(--studio-accent)]">
        <RotateCcw className="size-3" />恢复默认参数
      </button>
    </div>
    <div className="flex flex-wrap gap-1.5">
      {sizes.map(([width,height]) => <button key={width+'x'+height} type="button" aria-pressed={width===s.width && height===s.height}
        className="rounded-lg border border-[var(--studio-border)] px-2 py-1.5 text-xs tabular-nums aria-pressed:border-blue-500 aria-pressed:bg-blue-500/10 aria-pressed:text-[var(--studio-accent)]"
        onClick={() => update({width,height})}>{width}×{height}</button>)}
    </div>
    <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-3">
      {field('width','宽度 · px',192,1280,16)}
      <button className="p-2" type="button" aria-label="交换宽高" onClick={() => update({width:s.height,height:s.width})}><ArrowLeftRight className="size-4"/></button>
      {field('height','高度 · px',192,1280,16)}
    </div>
    <div className="grid gap-2">
      <strong>生成档位</strong>
      {(['standard', 'preview'] as const).map(key => {
        const profile = magiProfiles[key]
        return <button key={key} type="button" aria-pressed={s.fps === profile.fps}
          className="flex flex-wrap items-center justify-between gap-1 rounded-lg border border-[var(--studio-border)] px-3 py-2 text-left aria-pressed:border-blue-500 aria-pressed:bg-blue-500/10 aria-pressed:text-[var(--studio-accent)]"
          onClick={() => update(profile)}>
          <span className="font-medium">{key === 'standard' ? '标准质量' : '快速预览'}</span>
          <span className="text-xs tabular-nums">{profile.fps} fps · {profile.steps} 步 · {profile.spark ? 'Spark' : 'DMD2 加速 LoRA'}</span>
        </button>
      })}
      {s.dmd2 && <p className="text-xs text-muted-foreground">适合预览构图和动作，人物表情和口型可能与标准版有差异。</p>}
    </div>
    {field('seconds','时长 · 秒',1,10)}
    <div className="grid grid-cols-2 gap-2">
      {field('shift','视频偏移 · Shift',0.1,20,0.1)}
      {field('audioShift','音频偏移 · Shift',0.1,20,0.1)}
    </div>
    <p className="text-xs leading-5 text-muted-foreground">帧数按模型要求对齐。大尺寸长视频可能超出显存或 60 分钟任务时限。</p>
  </fieldset>
}
