import {RenderProgress} from '@/features/kit/RenderProgress'
import {current,liveFor,stopCurrent,useQueue,cancelWaiting} from '@/stores/renderQueue'
import {useStudioStore} from '@/stores/useStudioStore'
import { useState } from 'react'
import { Clapperboard, Film, Image, Scan } from 'lucide-react'
import { QuickCreateView } from '@/features/quick/QuickCreateView'
import { MagiPanel } from '@/features/kit/MagiPanel'

const models = [
  { id: 'video', name: 'H3', icon: Film, description: '视频 · 首尾帧 · 参考' },
  { id: 'magi2', name: 'MAGI-2', icon: Clapperboard, description: '首帧 · 图片 · 全能参考' },
  { id: 'image', name: '图片', icon: Image, description: 'H3 Image · Ideogram' },
  { id: 'upscale', name: '超清', icon: Scan, description: '图片与视频放大' }
] as const

export function ProfessionalView() {
  const [model, setModel] = useState<typeof models[number]['id']>('video')
  const row=useQueue(current)
  const live=liveFor(row,useStudioStore(s=>s.liveJobs))
  const stopping=useQueue(s=>s.stopping)
  const waiting=useQueue(s=>s.rows.find(r=>r.kind===model&&r.phase==='waiting'))
  return <div className="flex min-w-0 flex-1 flex-col">
    <header className="flex flex-wrap items-center gap-3 border-b border-[var(--studio-border)] bg-[var(--studio-surface)] px-5 py-3">
      <h1 className="mr-2 text-base font-semibold">创作模型</h1>
      <div role="group" aria-label="选择创作模型" className="flex flex-wrap gap-2">
        {models.map(({id, name, icon: Icon, description}) =>
          <button type="button" key={id} aria-pressed={model === id} onClick={() => setModel(id)}
            className="flex items-center gap-3 rounded-xl border border-[var(--studio-border)] px-4 py-2 text-left transition-colors hover:bg-blue-500/5 aria-pressed:border-blue-500/60 aria-pressed:bg-blue-500/10 aria-pressed:text-[var(--studio-accent)]">
            <Icon className="size-5" />
            <span><strong className="block text-sm">{name}</strong><span className="block text-xs text-muted-foreground">{description}</span></span>
          </button>)}
      </div>
    </header>
    {row&&model===row.kind&&<RenderProgress state="running" started={row.started??row.created} live={live}
      stopping={stopping} canStop={!!live} stop={()=>void stopCurrent(row.id)} />}
    {waiting&&<button className="py-2 text-sm" type="button" onClick={()=>cancelWaiting(waiting.id)}>取消排队 · {waiting.id.slice(0,6)}</button>}
    {model !== 'magi2' && <QuickCreateView key={model} professional={model} />}
    <MagiPanel active={model === 'magi2'} />
  </div>
}
