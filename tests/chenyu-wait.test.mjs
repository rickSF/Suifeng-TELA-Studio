import { test } from 'node:test'
import assert from 'node:assert/strict'
import { waitForChenYu, pauseForBoot } from '../src/shared/lib/chenyuWait.ts'

const first = { kind: 'waiting', choice: 'a'.repeat(64) }
const connected = { kind: 'connected' }
function simulate(retry, onProgress = () => {}) {
  let ms = 0
  const controller = new AbortController()
  return waitForChenYu(first, controller.signal, retry,
    (idle, t) => onProgress(controller, idle, t), () => ms,
    async (_, step) => { ms += step })
}
test('five minute cold start retries only the original instance', async () => {
  let n = 0
  assert.deepEqual(await simulate((...args) => {
    assert.deepEqual(args, [first.choice])
    return ++n === 30 ? connected : first
  }), connected)
  assert.equal(n, 30)
})
test('stop waiting prevents further login', async () => {
  await assert.rejects(simulate(() => assert.fail(), c => c.abort()), /停止等待/)
  const c = new AbortController()
  const done = pauseForBoot(c.signal, 60000)
  c.abort()
  await done
})
test('timeout never triggers a new order', async () => {
  let n = 0
  await assert.rejects(simulate(() => { n++; return first }), /10 分钟/)
  assert.equal(n, 59)
})
test('changed identity, quote and auth refusal are terminal', async () => {
  for (const r of [{...first, choice:'b'.repeat(64)}, {kind:'quote'}, {kind:'choose'}]) {
    await assert.rejects(simulate(() => r), /变化/)
  }
  let n = 0
  await assert.rejects(simulate(() => { n++; throw Error('403') }), /403/)
  assert.equal(n, 1)
})
