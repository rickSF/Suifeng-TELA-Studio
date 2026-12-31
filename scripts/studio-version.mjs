// The same source tree is used for Windows and both authenticated WebUI services.
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { strict as assert } from 'node:assert'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = path => readFileSync(join(root, path), 'utf8')
const current = JSON.parse(read('package.json')).version
const mode = process.argv[2] ?? 'check'
assert(['check','next','sync','id'].includes(mode) && process.argv.length <= 3, 'check | next | sync | id')
assert(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(current))
const nums = current.split('.').map(Number)
if (mode === 'next') nums[2]++
assert(nums.every(n => n < 65536), 'Windows version component out of range')
const version = nums.join('.')
const changes = new Map()
function mirror(file, re, count=1) {
  const raw = read(file)
  let seen = 0
  const text = raw.replace(re, (_, prefix, previous) => {
    seen++
    if (mode !== 'sync') assert.equal(previous,current,file + ' drift')
    return prefix + version
  })
  assert.equal(seen,count,file + ' unexpected version count')
  if (text !== raw) changes.set(file,[raw,text])
}
mirror('package.json',/^(\s*"version": ")([\d.]+)(?=",)/gm)
mirror('src-tauri/tauri.conf.json',/^(\s*"version": ")([\d.]+)(?=",)/gm)
mirror('src-tauri/Cargo.toml',/^(\[package\]\r?\nname = "tela-studio"\r?\nversion = ")([\d.]+)(?=")/gm)
mirror('src-tauri/Cargo.lock',/^(name = "tela-studio"\r?\nversion = ")([\d.]+)(?=")/gm)
mirror('cloud/chenyu/pod/start_private.py',/(suifeng-v|本机 v)(\d+\.\d+\.\d+)/g,3)
mirror('cloud/chenyu/README.md',/(suifeng-v)(\d+\.\d+\.\d+)/g)
assert(read('src/shared/constants/brand.ts').includes('appVersion: studioVersion'))
assert(read('src-tauri/src/web/compute.rs').includes('env!("CARGO_PKG_VERSION")'))
if (mode === 'next') {
  const file = 'src/shared/cloud-release.json'
  const input = read(file)
  const client = JSON.parse(input).client
  assert(Number.isSafeInteger(client + 1) && client > 0)
  const output = input.replace(/("client": )\d+,/, '$1' + String(client + 1) + ',')
  assert.equal(JSON.parse(output).client,client + 1)
  changes.set(file,[input,output])
}
if (mode === 'next' || mode === 'sync') {
  const written = []
  try {
    for (const [file,[old,text]] of changes) {
      assert.equal(read(file),old)
      written.push(file)
      writeFileSync(join(root,file),text)
    }
  } catch (error) {
    for (const file of written.reverse()) writeFileSync(join(root,file),changes.get(file)[0])
    throw error
  }
}
console.log('v'+version)
