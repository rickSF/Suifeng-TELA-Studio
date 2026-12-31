import { test } from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'

const read = path => readFileSync(new URL('../'+path,import.meta.url),'utf8')
const code = stripTypeScriptTypes(read('src/features/kit/magiProfiles.ts'))
const {magiProfiles,restoreProfile} = await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'))
const page = read('cloud/xgc/magi131/index.html')
const script = read('cloud/xgc/magi131/app.js')
const web = Function('return '+script.match(/function profileSettings[^]*?\n}/)[0])()
test('both UIs offer identical native frame rates, steps and exclusive accelerators',()=>{
  assert.deepEqual(magiProfiles.standard,{fps:25,steps:16,dmd2:false,spark:true,attention:'native'})
  assert.deepEqual(magiProfiles.preview,{fps:12.5,steps:8,dmd2:true,spark:false,attention:'native'})
  for(const key of ['standard','preview']) assert.deepEqual(web(key),magiProfiles[key])
  assert.match(page,/value="standard" selected/)
  assert.doesNotMatch(page,/id="(attention|steps|dmd2|fps)"/)
})
test('old settings cannot leak manual options and preview survives restore',()=>{
  const size={width:512,height:896,seconds:10,shift:7,audioShift:3}
  assert.deepEqual(restoreProfile({...size,fps:20,steps:8,dmd2:true,attention:'hybrid'}),{...size,...magiProfiles.standard})
  assert.deepEqual(restoreProfile({...size,...magiProfiles.preview,spark:true}),{...size,...magiProfiles.preview})
})
