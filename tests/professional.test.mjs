import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'

const file = p => readFileSync(new URL('../src/'+p,import.meta.url),'utf8')
const load = src => import('data:text/javascript;base64,'+Buffer.from(stripTypeScriptTypes(src)).toString('base64'))
test('professional route round trip stays independent from quick', async () => {
  const src=file('shared/lib/studioRouter.ts').replace(/^import .*from .*$/gm,'')
  const router=await load("const isTauriRuntime=()=>true; const window={location:{hash:'#/professional'}};\n"+src)
  assert.deepEqual(router.parseStudioRoute(),{viewMode:'home',homeSection:'professional'})
})
test('Magi sends settings only to a capable service and can still read old jobs', async () => {
  let captured, capable=false, rejected=0
  const job={id:'a'.repeat(32),request:'b'.repeat(32),started:1,finished:null,seed:123,state:'running'}
  globalThis.magiMock=async (path,options) => {
    if (path==='/magi2/status') return Response.json({busy:false,ready:true,jobs:[],parameterVersion:capable?1:undefined})
    assert.equal(path,'/magi2/render')
    captured=JSON.parse(options.body)
    if (rejected) return new Response(null,{status:rejected})
    return Response.json(job,{status:202})
  }
  const api=await load(file('features/kit/magi2.ts').replace("import { magiProfiles } from './magiProfiles'",file('features/kit/magiProfiles.ts')).replace(/^import \{ cloudAddress, .*$/m,
    "const serviceFetch=globalThis.magiMock, cloudAddress=()=> 'https://abc123def-80.container.x-gpu.com', isCloud=()=>true, isXgcClient=()=>true, managedChenyu=()=>false, computeBase=()=>'/session'"))
  delete globalThis.magiMock
  assert.equal((await api.readMagi()).adjustable,false)
  const payload={seed:123,prompt:'红纸船',request:job.request}
  await api.submitMagi(payload)
  assert.deepEqual(captured,payload)
  capable=true
  assert.equal((await api.readMagi()).adjustable,true)
  assert.deepEqual(api.magiDefaults,{width:896,height:512,seconds:2,shift:7,audioShift:3,...api.magiProfiles.standard})
  const settings={...api.magiDefaults,seconds:4,width:512,height:896,...api.magiProfiles.preview}
  await api.submitMagi({...payload,settings})
  assert.deepEqual(captured.settings,settings)
  const actual = {...payload,prompt:'船'.repeat(580),settings:{...api.magiDefaults,seconds:10,spark:true}}
  await api.submitMagi(actual)
  assert.deepEqual(captured,actual)
  for (rejected of [400,422]) await assert.rejects(api.submitMagi(actual),api.MagiRejection)
  rejected=504
  await assert.rejects(api.submitMagi(actual), error=>!(error instanceof api.MagiRejection))
})
test('parameter validation enforces renderer limits',async()=>{
  const src=file('features/kit/MagiParameters.tsx')
  const {parameterError}=await load(src.slice(src.indexOf('export function parameterError'),src.indexOf('export function MagiParameters')))
  const ok={width:1280,height:720,seconds:5,fps:25,steps:16,shift:7,audioShift:3,spark:false}
  assert.equal(parameterError(ok),'')
  for(const bad of [{width:1279},{height:1280},{seconds:11},{steps:0},{shift:21},{audioShift:0}])
    assert.ok(parameterError({...ok,...bad}))
})
