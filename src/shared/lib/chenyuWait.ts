import type { ChenYuChoice } from './compute'

type Waiting = Extract<ChenYuChoice, { kind: 'waiting' }>
type Connected = Extract<ChenYuChoice, { kind: 'connected' }>

export function pauseForBoot(signal: AbortSignal, ms: number) {
  return new Promise<void>(resolve => {
    if (signal.aborted) return resolve()
    const timer = setTimeout(done, ms)
    function done() {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })
}

// Only repeat a pinned, read-only discovery before connecting. Never replay a
// quote, order ticket or project transfer. An in-flight login must finish.
export async function waitForChenYu(
  first: Waiting, signal: AbortSignal,
  retry: (choice: string) => Promise<ChenYuChoice>,
  progress: (waiting: boolean, elapsed: number) => void,
  now = Date.now, pause = pauseForBoot,
): Promise<Connected> {
  const started = now()
  const deadline = started + 600_000
  const pinned = first.choice
  if (!/^[0-9a-f]{64}$/.test(pinned)) throw new Error('无法确认晨羽实例，请重新连接。')
  while (now() < deadline) {
    progress(true, Math.floor((now() - started) / 1000))
    await pause(signal, Math.min(10_000, Math.max(0, deadline - now())))
    if (signal.aborted) throw new Error('已停止等待。实例仍可能计费，不再使用时请到晨羽控制台关机。')
    if (now() >= deadline) break
    progress(false, Math.floor((now() - started) / 1000))
    const result = await retry(pinned)
    if (result.kind === 'connected') return result
    if (result.kind !== 'waiting' || result.choice !== pinned) {
      throw new Error('晨羽实例或服务地址发生变化，请重新连接。')
    }
  }
  throw new Error('等待晨羽服务已满 10 分钟。请检查原实例，不要重复开机。空闲时请到控制台关机。')
}
