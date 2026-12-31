import { Check, Clock3, Film, Image, ListOrdered, Maximize, Pause, Play, Square, Trash2, X } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/primitives'
import { useStudioStore } from '@/stores/useStudioStore'
import { writeLocalJson } from '@/shared/lib/studioStorage'
import { isCloud, isNativeHost } from '@/shared/lib/compute'
import {
  cancelWaiting, clearEnded, retryFailed, current, labels, liveFor, pending, stopCurrent, toggleQueue, useQueue, type Row
} from '@/stores/renderQueue'

function Summary({ row }: { row: Row }) {
  const Icon = row.kind === 'image' || row.kind === 'workshop' ? Image
    : row.kind === 'take' || row.kind === 'upscale' ? Maximize : Film
  return (
    <div className="flex min-w-0 flex-1 items-center gap-3">
      <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-[var(--studio-surface-2)] text-[var(--studio-accent)]">
        <Icon className="size-5" />
      </div>
      <div className="min-w-0">
        <div className="mb-1 flex items-center gap-2 text-xs text-muted-foreground">
          <span className="shrink-0 font-medium text-[var(--studio-accent)]">{labels[row.kind]}</span>
          <span className="truncate">{row.projectName || '快速创作'}</span>
          <time className="shrink-0 tabular-nums">{new Date(row.created).toLocaleTimeString('zh-CN')}</time>
        </div>
        <p className="truncate text-sm font-semibold" title={row.title}>{row.title}</p>
        {row.detail && <p className="mt-0.5 truncate text-xs text-muted-foreground" title={row.detail}>{row.detail}</p>}
      </div>
    </div>
  )
}

const phaseText = { running: '运行中', waiting: '等待中', done: '已完成', failed: '失败', cancelled: '已取消', unknown: '待核对' }
const panel = 'rounded-2xl border border-[var(--studio-border)] bg-[var(--studio-surface)] shadow-xs'
export function QueueView() {
  const { rows, paused, stopping, problem } = useQueue()
  const running = useQueue(current)
  const live = liveFor(running, useStudioStore(s => s.liveJobs))
  const waiting = rows.filter(r => r.phase === 'waiting')
  const ended = rows.filter(r => !pending(r))
  const [confirm, setConfirm] = useState('')
  const go = useStudioStore(s => s.setHomeSection)
  const gpu = useStudioStore(s => s.doctor?.gpuName)
  const visit = async (r: Row) => {
    if (r.projectId && r.shotId) {
      await useStudioStore.getState().openProject(r.projectId)
      const state = useStudioStore.getState()
      if (state.activeProject?.id === r.projectId && state.activeProject.shots.some(x => x.id === r.shotId))
        state.setActiveShotId(r.shotId)
    } else if (r.kind === 'refmod') {
      writeLocalJson('v12:active','refmod')
      go('tools')
    } else if (r.outputId) {
      useQueue.setState({ focus: r.outputId })
      go('quick')
    } else go('history')
  }
  return (
    <section className="min-w-0 flex-1 overflow-y-auto bg-[var(--studio-surface-2)]/50 p-5 lg:p-8">
      <div className="mx-auto flex max-w-5xl flex-col gap-5">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">任务队列</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {isCloud() ? '云端' : isNativeHost() ? '本机' : '当前网页服务'}{gpu && ' · ' + gpu}　按提交顺序执行，可继续编辑和提交其他项目。
            </p>
          </div>
          <div className="flex gap-2">
            <Button variant="secondary" disabled={!!problem} onClick={toggleQueue}>
              {paused ? <Play /> : <Pause />}{paused ? '继续队列' : '暂停队列'}
            </Button>
            <Button onClick={() => go('quick')}>快速创作</Button>
          </div>
        </header>
        {(paused || problem) && <div role="status" className="rounded-xl bg-amber-500/10 px-4 py-3 text-sm">
          {problem || (running ? '当前任务会继续执行，后续任务已暂停。' : '队列已暂停。确认等待列表后，点击「继续队列」按顺序执行。')}
        </div>}
        {running && <article className={panel + ' space-y-4 p-5'}>
          <div className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-2 text-sm font-semibold text-[var(--studio-accent)]">
              <span className="size-2 animate-pulse rounded-full bg-current" />运行中
            </span>
            {confirm === running.id && !stopping ? <div className="flex gap-2">
              <Button variant="secondary" size="sm" onClick={() => setConfirm('')}>返回</Button>
              <Button variant="destructive" size="sm" onClick={() => void stopCurrent(running.id)}>确认停止当前任务</Button>
            </div> : <Button variant="secondary" size="sm" disabled={stopping || !live || live.status === 'saving'}
              onClick={() => setConfirm(running.id)}><Square />{stopping ? '正在停止' : '停止当前任务'}</Button>}
          </div>
          <Summary row={running} />
          <div className="space-y-2">
            <div className="flex justify-between gap-3 text-xs text-muted-foreground">
              <span>{live?.phaseLabel || '正在准备任务，等待引擎响应'}</span>
              {live && <strong className="tabular-nums text-[var(--studio-accent)]">{live.progress}%</strong>}
            </div>
            <Progress value={live?.progress ?? 0} />
          </div>
        </article>}
        <div className={panel}>
          <h2 className="flex items-center gap-2 px-5 py-4 text-sm font-semibold">
            <ListOrdered className="size-4" />等待中 <span className="tabular-nums text-muted-foreground">{waiting.length}</span>
          </h2>
          {!waiting.length && <div className="flex flex-col items-center gap-2 border-t border-[var(--studio-border)] px-4 py-10 text-sm text-muted-foreground">
            <Clock3 className="mb-1 size-7 opacity-60" />
            <strong className="text-foreground">{running ? '没有其他等待任务' : '队列空闲'}</strong>
            <span>在快速创作、创作工具或导演台提交任务后，可在这里查看进度。</span>
          </div>}
          {waiting.map((r, i) => <div key={r.id} className="flex items-center gap-4 border-t border-[var(--studio-border)] px-5 py-4">
            <span className="w-5 text-center text-sm tabular-nums text-muted-foreground">{i + 1}</span>
            <Summary row={r} />
            <Button variant="secondary" size="sm" disabled={!!problem} onClick={() => cancelWaiting(r.id)}><X />取消排队</Button>
          </div>)}
        </div>
        {ended.length > 0 && <div className={panel}>
          <div className="flex items-center justify-between px-5 py-3">
            <h2 className="flex items-center gap-2 text-sm font-semibold"><Check className="size-4" />最近结束 · {ended.length}</h2>
            <Button size="sm" variant="ghost" disabled={!!problem} title="仅清除已结束任务的队列记录，保留生成历史和作品" onClick={clearEnded}>
              <Trash2 />清除已结束记录
            </Button>
          </div>
          {ended.map(r => <div key={r.id} className="border-t border-[var(--studio-border)] px-5 py-3">
            <div className="flex items-center gap-4">
              <Summary row={r} />
              <span className={'shrink-0 text-xs font-semibold ' + (r.phase === 'done' ? 'text-emerald-600' : r.error ? 'text-rose-500' : 'text-muted-foreground')}>{phaseText[r.phase]}</span>
              {r.phase !== 'cancelled' && <Button variant="secondary" size="sm" onClick={() => void visit(r)}>
                {r.kind === 'refmod' ? '角色卡' : r.shotId ? '原分镜' : r.outputId ? '查看作品' : '生成历史'}
              </Button>}
            </div>
            {r.phase === 'failed' && r.work && <Button size="sm" className="ml-[52px]" onClick={()=>retryFailed(r.id)}>重新加入队列</Button>}
            {r.error && <p className="mt-2 break-all pl-[52px] text-xs leading-5 text-rose-500">{r.error}</p>}
          </div>)}
        </div>}
      </div>
    </section>
  )
}
