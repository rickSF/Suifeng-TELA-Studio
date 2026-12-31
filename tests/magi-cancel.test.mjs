import { test } from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
test('cancel uses only the current job id, keeps busy during teardown, accepts completed cancellation',async()=>{
 const job={id:'a'.repeat(32),request:'b'.repeat(32),started:1,finished:null,seed:123,state:'running',progress:{step:3,steps:16,elapsed:61,eta:183,stage:'sample'}}
 let count=0
 globalThis.mock=async (path,opt)=>{
   if(path==='/magi2/status')return Response.json({media:['first','image','video','audio'],cancelVersion:1,busy:job.state!=='cancelled',ready:true,jobs:[job]})
   assert.equal(path,'/magi2/cancel/'+job.id)
   assert.equal(opt.body,'{}')
   assert.equal(opt.method,'POST')
   job.state='cancelling';count++
   return Response.json(job)
 }
 const profiles=readFileSync(new URL('../src/features/kit/magiProfiles.ts',import.meta.url),'utf8')
 const code=readFileSync(new URL('../src/features/kit/magi2.ts',import.meta.url),'utf8').replace("import { magiProfiles } from './magiProfiles'",profiles).replace(/^import \{ cloudAddress, .*$/m,
  "const serviceFetch=globalThis.mock, cloudAddress=()=> 'https://abc123def-80.container.x-gpu.com', isCloud=()=>true, isXgcClient=()=>true, managedChenyu=()=>false, computeBase=()=>'/session'")
 const api=await import('data:text/javascript;base64,'+Buffer.from(stripTypeScriptTypes(code)).toString('base64'))
 const state=await api.readMagi()
 assert.equal(state.cancel,true)
 assert.equal(state.jobs[0].progress.eta,183)
 await api.cancelMagi(state.jobs[0])
 assert.equal((await api.readMagi()).busy,true)
 await assert.rejects(api.cancelMagi(job))
 job.state='cancelled'
 assert.equal((await api.readMagi()).busy,false)
 assert.equal(count,1)
 delete globalThis.mock
})
