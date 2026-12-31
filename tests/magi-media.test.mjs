import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
const src=readFileSync(new URL('../src/features/kit/MagiMedia.tsx',import.meta.url),'utf8')
const functions=src.slice(src.indexOf('export type Mode'),src.indexOf('function Preview'))
const {mediaProblem,encodeAssets,tag}=await import('data:text/javascript;base64,'+Buffer.from(stripTypeScriptTypes(functions+'\nexport {tag}')).toString('base64'))
const supported=['first','video','image','audio']
const assets=['first','video','image','audio','image'].map(kind=>({kind,file:{name:'private.mp4'}}))
test('first frame is not counted as a figure, even for mixed uploads',()=>{
 assert.deepEqual(assets.map((_,i)=>tag(assets,i)),['首帧','@Video1','@Image1','@Audio1','@Image2'])
 assert.equal(mediaProblem('全能参考',assets,supported,'@Video1 @Image2 @Audio1'),'')
 assert.ok(mediaProblem('全能参考',assets,supported,'@Image3'))
 assert.ok(mediaProblem('图生视频',[],supported,'test'))
 assert.equal(mediaProblem('文生视频',[],[],'船'),'')
 assert.ok(mediaProblem('文生视频',[],[],'@Image1'))
})
test('reject unsupported server roles before generating',()=>{
 assert.ok(mediaProblem('全能参考',assets,['first'],'船'))
 assert.ok(mediaProblem('图生视频',[assets[0]],[],'船'))
 assert.equal(mediaProblem('图生视频',[assets[0]],['first'],'船'),'')
})
test('ordered bytes only, no filename or local path sent',async()=>{
 globalThis.FileReader=class{readAsDataURL(){this.result='data:video/mp4;base64,AAAA';this.onload()}}
 assert.deepEqual(await encodeAssets(assets),assets.map(({kind})=>({kind,data:'AAAA'})))
 delete globalThis.FileReader
})
