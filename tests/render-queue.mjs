// Run with node --test tests/render-queue.mjs. Uses the same TS module and Tauri bridge as the desktop.
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { setImmediate as tick } from 'node:timers/promises'

const require = createRequire(import.meta.url)
const { buildSync } = createRequire(require.resolve('vite'))('esbuild')
const root = fileURLToPath(new URL('../', import.meta.url))
const js = buildSync({
  absWorkingDir: root, entryPoints: ['src/stores/renderQueue.ts'], bundle: true,
  write: false, platform: 'node', format: 'cjs', tsconfig: 'tsconfig.json'
}).outputFiles[0].text

// Ordinary fixtures have isolated WebViews. Simulate a held Web Lock separately.
const locks = navigator.locks
async function setup(storage = new Map(), root = 'qa', lockManager = undefined, web = false) {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager })
  const calls = []
  let stop = 0
  globalThis.window = web ? { dispatchEvent() {} } : { __TAURI_INTERNALS__: { invoke(cmd, args) {
    if (cmd === 'cancel_render_jobs') { stop += 1; return Promise.resolve() }
    const p = Promise.withResolvers()
    calls.push({ cmd, args, ...p })
    return p.promise
  } } }
  globalThis.localStorage = { getItem: key => storage.get(key), setItem: (key,val) => storage.set(key,val) }
  const mod = { exports: {} }
  new Function('module','require',js)(mod,require)
  const q = mod.exports
  await q.initQueue(root, { notice() {}, finished() {} })
  return { q, calls, storage, state: q.useQueue.getState, stopped: () => stop }
}

const quick = (kind, prompt) => ({ title: prompt, detail: 'test', work: { kind, request: { prompt, refImagePaths: ['img1'] } } })
const up = {title: 'up', detail: 'test', work: {kind:'upscale',engine:'relayvsr',source:'x.png',options:{detail:0.5}}}

test('FIFO across projects, immutable prompt and material list, no parallel dispatch', async () => {
  const { q, calls, state } = await setup()
  const p = {id:'P1',shots:[{id:'s1',prompt:'old',takes:[]}]}
  const item = quick('image','old image')
  q.enqueue([{projectId:'P1',shotId:'s1',title:'video',work:{kind:'shot',snapshot:q.shotSnapshot(p,'s1')}}])
  q.enqueue([item])
  q.enqueue([{projectId:'P2',shotId:'s1',title:'project B',work:{kind:'take',takeId:'b',engine:'relayvsr'}}])
  q.enqueue([up])
  p.shots[0].prompt='edited'
  item.work.request.refImagePaths.push('img2')
  item.work.request.prompt='changed'
  assert.equal(calls.length,1)
  assert.equal(calls[0].args.snapshot.shots[0].prompt,'old')
  assert.equal(q.liveFor(q.current(state()),{s1:{projectId:'P2',status:'in_progress'}}),undefined)
  calls[0].resolve({id:'P1'}); await tick()
  assert.deepEqual(calls[1].args.request, { prompt:'old image',refImagePaths:['img1'] })
  calls[1].resolve({id:'image'}); await tick()
  assert.equal(calls[2].args.projectId,'P2')
  calls[2].resolve({id:'P2'}); await tick()
  assert.equal(calls[3].cmd,'quick_upscale_video')
  calls[3].resolve({id:'up'}); await tick()
  assert.equal(q.countQueue(state()),0)
  assert.ok(state().rows.every(r=>r.phase==='done' && !r.work))
})

test('double click, targeted removal, pause, failure isolation and clearing summaries', async () => {
  const { q, calls, state, stopped } = await setup()
  const first=q.enqueue([quick('video','first')])
  assert.equal(q.enqueue([quick('video','first')]),undefined)
  const second=q.enqueue([up])
  q.enqueue([quick('image','next')])
  q.cancelWaiting(second)
  q.cancelWaiting(first)
  assert.equal(stopped(),0)
  assert.equal(q.current(state()).id,first)
  q.toggleQueue()
  calls[0].reject('model missing');await tick()
  assert.equal(calls.length,1)
  assert.equal(state().rows.find(r=>r.id===second).phase,'cancelled')
  assert.equal(state().rows.find(r=>r.id===first).phase,'failed')
  q.clearEnded()
  assert.equal(q.countQueue(state()),1)
  q.toggleQueue()
  assert.equal(calls[1].cmd,'quick_run_image')
  await q.stopCurrent(first)
  assert.equal(stopped(),0)
  await q.stopCurrent(q.current(state()).id)
  assert.equal(stopped(),1)
  calls[1].reject('已取消');await tick()
  assert.equal(state().rows[0].phase,'cancelled')
})

test('restart only restores waiting jobs, does not replay the last running request', async () => {
  const { q, storage } = await setup()
  q.enqueue([quick('image','in flight'),quick('video','next'),up])
  const other = await setup(storage,'another-kit')
  assert.equal(other.state().rows.length,0)
  const restored = await setup(storage)
  assert.equal(restored.calls.length,0)
  assert.equal(restored.state().paused,true)
  assert.deepEqual(restored.state().rows.map(r=>r.phase),['waiting','waiting','unknown'])
  restored.q.toggleQueue()
  assert.equal(restored.calls[0].cmd,'quick_run_video')
  restored.calls[0].reject('failed'); await tick()
  assert.equal(restored.calls[1].cmd,'quick_upscale_video')
})

test('persistence errors never start unsaved jobs or erase corrupt storage', async () => {
  const {q,calls,state}=await setup()
  globalThis.localStorage.setItem=()=>{throw Error('quota')}
  q.enqueue([up])
  assert.ok(state().problem)
  assert.equal(calls.length,0)
  const storage=new Map([['tela:queue:v1:qa','bad-json']])
  const broken=await setup(storage)
  broken.q.enqueue([up])
  assert.ok(broken.state().problem)
  assert.equal(broken.calls.length,0)
  assert.equal([...storage.values()][0],'bad-json')
})

test('a second WebView cannot dispatch into an owned workspace', async t => {
  if (!locks) return t.skip('Web Locks unavailable')
  const storage = new Map()
  const owner = await setup(storage,'locked',locks)
  assert.equal(owner.state().problem,'')
  const other = await setup(storage,'locked',locks)
  assert.match(other.state().problem,/另一个窗口/)
  other.q.enqueue([up])
  assert.equal(other.calls.length,0)
})

test('850 ms covers A B A clicks, preserves batches, distinct seeds and later clicks', async t => {
  const { q, state } = await setup()
  let now = Date.now()
  const clock = Date.now
  t.after(() => { Date.now = clock })
  Date.now = () => now
  const job = (projectId, seed = 1) => {
    const item = quick('image', 'same')
    item.work.request.seed = seed
    return { ...item, projectId }
  }
  assert.ok(q.enqueue([job('A')]))
  assert.ok(q.enqueue([job('B')]))
  assert.ok(q.enqueue([job('A', 2)]))
  assert.ok(q.enqueue([job('A'), job('A')]))
  now += 849
  assert.equal(q.enqueue([job('A')]), undefined)
  assert.equal(q.enqueue([job('A'), job('A')]), undefined)
  now++
  assert.ok(q.enqueue([job('A')]))
  assert.deepEqual(state().rows.map(r => r.projectId), ['A', 'B', 'A', 'A', 'A', 'A'])
})

const storageKey = 'tela:queue:v1:qa'
const json = (body, status = 200) => new Response(JSON.stringify(body), { status })
const task = id => 'wt_' + id.replaceAll('-', '')
const completed = id => ({ taskId: task(id), cmd: 'quick_run_image', status: 'succeeded', result: { id: 'ok' } })

// No network calls. A web restart discards all handlers, preserving only the workspace queue.
function transport(t, fetch) {
  const original = { fetch: globalThis.fetch, EventSource: globalThis.EventSource }
  t.after(() => Object.assign(globalThis, original))
  let emit
  globalThis.fetch = fetch
  globalThis.EventSource = class {
    static CLOSED = 2
    close() {}
    addEventListener(name, callback) {
      assert.equal(name, 'tela')
      emit = payload => callback({ data: JSON.stringify({ event: 'tela://web-task-done', payload }) })
    }
  }
  return payload => emit(payload)
}

test('Web SSE ignores incorrect command or ID, a matching event settles exactly once', async t => {
  let rid
  const storage = new Map(), methods = []
  const send = transport(t, async (url, options) => {
    methods.push(options.method)
    rid = new URL(url, 'http://localhost').searchParams.get('request_id')
    assert.equal(JSON.parse(storage.get(storageKey))[0].requestId, rid)
    return json({ taskId: task(rid) }, 202)
  })
  const { q, state } = await setup(storage, 'qa', undefined, true)
  q.enqueue([quick('image', 'SSE')])
  await tick()
  assert.ok(rid)
  send({ ...completed(rid), cmd: 'quick_run_video' })
  send(completed(crypto.randomUUID()))
  await tick()
  assert.equal(state().rows[0].phase, 'running')
  send(completed(rid))
  await tick()
  assert.equal(state().rows[0].phase, 'done')
  assert.equal(state().rows[0].outputId, 'ok')
  assert.deepEqual(methods, ['POST'])
})

for (const fault of ['cmd', 'taskId']) {
  test('Web poll refuses mismatched ' + fault + ' without starting next job', async t => {
    const methods = []
    let rid
    const read = Promise.withResolvers()
    transport(t, async (url, options) => {
      methods.push(options.method || 'GET')
      if (options.method === 'POST') {
        rid = new URL(url, 'http://localhost').searchParams.get('request_id')
        return json({ taskId: task(rid) }, 202)
      }
      read.resolve(url)
      return json({ ...completed(rid), [fault]: 'other' })
    })
    const { q, state } = await setup(new Map(), 'qa', undefined, true)
    q.enqueue([quick('image', 'poll'), up])
    assert.equal(await read.promise, '/api/tasks/' + task(rid))
    await tick()
    assert.deepEqual(methods, ['POST', 'GET'])
    assert.equal(state().paused, true)
    assert.deepEqual(state().rows.map(r => r.phase), ['waiting', 'unknown'])
  })
}

test('lost POST response and client restart recover the original job by GET, no replay', async t => {
  const storage = new Map(), calls = []
  let rid
  const send = transport(t, async (url, opts) => {
    calls.push(opts.method === 'POST' ? 'POST' : url)
    if (opts.method === 'POST') {
      rid = new URL(url, 'http://localhost').searchParams.get('request_id')
      throw new TypeError('Failed to fetch')
    }
    if (calls.length === 2) throw new TypeError('NetworkError')
    return json({ ...completed(rid), status: 'running', result: null })
  })
  const first = await setup(storage, 'qa', undefined, true)
  first.q.enqueue([quick('image', 'lost'), up])
  await tick()
  assert.equal(first.state().rows[1].phase, 'unknown')
  assert.equal(first.state().rows[1].requestId, rid)
  const restored = await setup(storage, 'qa', undefined, true)
  await tick()
  assert.equal(restored.q.current(restored.state()).requestId, rid)
  send(completed(rid))
  await tick()
  assert.deepEqual(calls, ['POST', '/api/tasks/' + task(rid), '/api/tasks/' + task(rid)])
  assert.deepEqual(restored.state().rows.map(r => r.phase), ['waiting', 'done'])
  assert.equal(restored.state().rows[1].outputId, 'ok')
  assert.equal(restored.state().paused, true)
})

test('restarted client reads receipts only for its own workspace, pauses on uncertain results', async t => {
  const rid = crypto.randomUUID()
  const responses = [
    json({}, 401), json({}, 404), json(completed(crypto.randomUUID())), json({ ...completed(rid), cmd: 'other' }),
    json(completed(rid))
  ]
  const calls = []
  transport(t, async (url, options) => {
    calls.push([options.method || 'GET', url])
    return responses.shift()
  })
  for (const result of ['unknown', 'unknown', 'unknown', 'unknown', 'done']) {
    const storage = new Map([[storageKey, JSON.stringify([
      { ...quick('image', 'prev'), id:'first', phase:'running', kind:'image', requestId:rid },
      { ...up, id:'next', phase:'waiting', kind:'upscale' }
    ])]])
    const other = await setup(storage, 'other', undefined, true)
    assert.equal(other.state().rows.length, 0)
    const restored = await setup(storage, 'qa', undefined, true)
    await tick()
    assert.equal(restored.state().paused, true)
    assert.deepEqual(restored.state().rows.map(r => r.phase), ['waiting', result])
  }
  assert.deepEqual(calls, Array(5).fill(['GET', '/api/tasks/' + task(rid)]))
})
