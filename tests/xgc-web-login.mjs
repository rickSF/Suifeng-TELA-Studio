import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { buildSync } = createRequire(require.resolve('vite'))('esbuild')
const js = buildSync({
  entryPoints: ['src/shared/lib/xgcWebLogin.ts'], bundle: true, write: false,
  platform: 'node', format: 'cjs'
}).outputFiles[0].text
const api = {}
const requests = []
let reply
new Function('module', 'fetch', js)({ get exports() { return api }, set exports(v) { Object.assign(api, v) } },
  async (...args) => { requests.push(args); return reply() })
const origin = 'https://abcdefgh-80.container.x-gpu.com'
const signal = new AbortController().signal
const info = { protocol: 'suifeng-studio/1', authRequired: true, authenticated: false }
const res = (marker = '1', body = info) =>
  Response.json(body, { headers: { 'X-Suifeng-Pair': marker } })

test('only an exact HTTPS instance host can trigger a local check', async () => {
  for (const host of ['http://127.0.0.1', 'https://foo.chenyu.cn', origin + '.example.org',
    origin + ':81', origin.replace('https:', 'http:'), origin.replace('-80.', '-8888.'),
    origin.replace('abcdefgh', 'short'), origin.replace('abcdef', 'abc-def')]) {
    assert.equal(await api.xgcWebCodePage(host, signal), null)
  }
  assert.equal(requests.length, 0)
})
test('legacy and unauthenticated protocols cannot supply the link', async () => {
  for (reply of [() => res(''), () => res('1, 1'), () => res('1', { ...info, authRequired: false }),
    () => res('1', { ...info, authenticated: true }), () => res('1', { ...info, protocol: 'legacy' }),
    () => new Response('offline', { status: 503 }), () => { throw Error('offline') }]) {
    assert.equal(await api.xgcWebCodePage(origin, signal), null)
  }
})
test('derive only the matching Jupyter web page, without credentials or query string', async () => {
  reply = () => res('1', { ...info, url: 'https://invalid.example.org' })
  const before = requests.length
  assert.equal(await api.xgcWebCodePage(origin, signal),
    'https://abcdefgh-8888.container.x-gpu.com/suifeng-pair/v1/web')
  assert.equal(requests.length, before + 1)
  assert.deepEqual(requests.at(-1), ['/api/compute/info',
    { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store', signal }])
})
test('reject a desktop code and arbitrary text in web code mode', () => {
  const sample = '0'.repeat(64)
  assert.equal(api.isXgcWebCode(' sfw1.' + sample + ' '), true)
  for (const wrong of ['sfd1.' + sample, sample, 'sfw1.' + sample + 'a', 'sfw1.', 'other']) {
    assert.equal(api.isXgcWebCode(wrong), false)
  }
})
