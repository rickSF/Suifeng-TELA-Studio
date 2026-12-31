import { getCurrentWebview } from '@tauri-apps/api/webview'
import { invoke } from '@tauri-apps/api/core'
import { useEffect,useState } from 'react'
export type Mode = '文生视频'|'图生视频'|'图片参考'|'全能参考'
export type Asset = {kind:'first'|'image'|'video'|'audio',file:File}
const modes:Mode[]=['文生视频','图生视频','图片参考','全能参考']
const caps={first:1,image:10,video:5,audio:5}
const labels={first:'首帧',image:'图片',video:'视频',audio:'音频'}
function tag(list:Asset[],i:number) {
  const kind=list[i].kind
  return kind==='first'?'首帧':'@'+kind[0].toUpperCase()+kind.slice(1)+list.slice(0,i+1).filter(x=>x.kind===kind).length
}
export function mediaProblem(mode:Mode,list:Asset[],supported:string[],prompt:string){
  if(mode!=='文生视频' && !list.length)return mode==='图生视频'?'请添加一张首帧。':'请添加参考素材。'
  if(list.some(x=>!supported.includes(x.kind)))return '当前实例尚未启用所选素材，请检查云端引擎及编码器。'
  const names=list.map((_,i)=>tag(list,i).toLowerCase())
  const bad=prompt.match(/@(image|video|audio)\d+/gi)?.find(x=>!names.includes(x.toLowerCase()))
  if(bad)return bad+' 没有对应素材，请检查引用。'
  return ''
}
export async function encodeAssets(list:Asset[]){
  return Promise.all(list.map(async ({kind,file})=>({kind,data:await new Promise<string>((resolve,reject)=>{
    const reader=new FileReader()
    reader.onerror=()=>reject(new Error('素材读取失败，请重新添加。'))
    reader.onload=()=>resolve(String(reader.result).split(',')[1])
    reader.readAsDataURL(file)
  })})))
}
function Preview({item}:{item:Asset}){
  const [url,setUrl]=useState('')
  useEffect(()=>{const u=URL.createObjectURL(item.file);setUrl(u);return ()=>URL.revokeObjectURL(u)},[item])
  if(!url)return null
  return item.kind==='video'?<video className="max-h-32 w-full" src={url} controls/>:item.kind==='audio'?<audio className="w-full" src={url} controls/>:<img className="h-24 w-full object-contain" alt={item.file.name} src={url}/>
}
type Props={mode:Mode,list:Asset[],disabled:boolean,prompt:string,change:(m:Mode,l:Asset[],p:string)=>void}
export function MagiMedia({mode,list,disabled,prompt,change}:Props){
  const [note,setNote]=useState('')
  const kinds:Asset['kind'][]=mode==='图生视频'?['first']:mode==='图片参考'?['image']:['first','image','video','audio']
  function add(files:FileList|File[],role?:Asset['kind']){
    const next=list.slice()
    for(const file of Array.from(files)){
      const kind=role??(mode==='图生视频'?'first':file.type.split('/')[0] as Asset['kind'])
      if(!kinds.includes(kind)||!file.type.startsWith((kind==='first'?'image':kind)+'/')||!file.size)return setNote('素材格式与模式不匹配。')
      if(next.filter(x=>x.kind===kind).length>=caps[kind]||next.length>=20)return setNote('已超过素材数量上限。')
      next.push({kind,file})
    }
    if(next.reduce((n,x)=>n+x.file.size,0)>32*1024**2)return setNote('单次素材合计最多 32 MiB。')
    setNote('');change(mode,next,prompt)
  }
  useEffect(()=>{
    if(disabled||mode==='文生视频'||!('__TAURI_INTERNALS__' in window))return
    let active=true
    const listener=getCurrentWebview().onDragDropEvent(async event=>{
      if(!active||event.payload.type!=='drop')return
      try{
        const dropped=await invoke<{name:string,mime:string,base64:string}[]>('take_magi_drop')
        if(active)add(dropped.map(x=>new File([Uint8Array.from(atob(x.base64),c=>c.charCodeAt(0))],x.name,{type:x.mime})))
      }catch{if(active)setNote('无法导入，请检查格式与大小，或点击添加素材。')}
    })
    return ()=>{active=false;void listener.then(stop=>stop()).catch(()=>{})}
  },[disabled,mode,list,prompt])
  function reorder(next:Asset[],target=mode){
    const p=prompt.replace(/@(image|video|audio)\d+/gi,t=>{
      const item=list.find((_,i)=>tag(list,i).toLowerCase()===t.toLowerCase())
      return !item?t:next.includes(item)?tag(next,next.indexOf(item)):''
    })
    setNote('');change(target,next,p)
  }
  return <fieldset disabled={disabled} className="grid gap-2 text-xs">
    <div className="flex flex-wrap gap-1">{modes.map(m=><button type="button" key={m} aria-pressed={mode===m}
      className="rounded-md border px-3 py-2 aria-pressed:bg-blue-600 aria-pressed:text-white"
      onClick={()=>{if(mode!==m && (!list.length||m==='全能参考'||window.confirm('切换模式会移除当前素材和对应引用，继续吗？')))reorder(m==='全能参考'?list:[],m)}}>{m}</button>)}</div>
    {mode!=='文生视频'&&<div className="grid gap-2 rounded-lg border border-dashed p-3" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();if(!disabled)add(e.dataTransfer.files)}}>
      <div className="flex flex-wrap gap-2">{kinds.map(k=><label key={k} className="cursor-pointer rounded-md bg-blue-500/10 px-3 py-2">＋ {labels[k]}
        <input className="sr-only" type="file" multiple={k!=='first'} accept={k==='video'?'video/mp4':k==='audio'?'audio/mpeg,audio/wav,audio/x-wav,audio/flac':'image/png,image/jpeg,image/webp'} onChange={e=>{if(e.target.files?.length)add(e.target.files,k);e.target.value=''}}/></label>)}</div>
      <p>拖入或选择素材 · 合计 32 MiB 以内。{mode==='图生视频'?'首帧将居中裁切至输出比例。':'点击编号引用。最多 10 张图、5 段视频和 5 段音频。视频、音频每段 2–30 秒，每类合计 ≤60 秒。'}</p>
      <div className="grid grid-cols-2 gap-2">{list.map((a,i)=><div className="grid min-w-0 gap-1" key={i}>
        <Preview item={a}/><span className="truncate">{a.file.name}</span>
        <div className="flex gap-2"><button type="button" className="text-blue-500" disabled={a.kind==='first'||prompt.length>1186} onClick={()=>change(mode,list,prompt+' '+tag(list,i)+' ')}>{tag(list,i)}</button>
        {i>0&&<button type="button" onClick={()=>{const n=list.slice();n.splice(i-1,0,...n.splice(i,1));reorder(n)}}>前移</button>}
        <button type="button" onClick={()=>reorder(list.filter(x=>x!==a))}>移除</button></div>
      </div>)}</div></div>}
    {note&&<p role="alert">{note}</p>}
  </fieldset>
}
