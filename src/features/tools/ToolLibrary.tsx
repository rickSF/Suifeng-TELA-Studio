import {useEffect,useState} from 'react'
import { ArrowRight, BookOpen, Plus, Trash2 } from 'lucide-react'
import { PromptOptimizeButton } from '@/features/kit/KitUi'
import { useStudioStore } from '@/stores/useStudioStore'
import { readLocalJson, writeLocalJson } from '@/shared/lib/studioStorage'
import { studioKey } from '@/shared/lib/compute'
import type {QuickDraftPrefill} from '@/shared/types/director'
type Recipe={name:string, created:number, data:Record<string,unknown>}
const draftKey='tela-studio:quick-draft:v1'
const recipesKey='v12:recipes'
const defaults:Omit<QuickDraftPrefill,'nonce'>[]=[
  {tab:'video',prompt:'清晨的薄雾越过山间石桥，镜头沿小溪缓慢前推。',aspectRatio:'16:9',preset:'turbo_draft',durationSec:3,refMode:'none',audioMode:'mute',latentUpscale:true},
  {tab:'image',prompt:'一间光线明亮的木工作坊，窗边的木屑泛出金色。',aspectRatio:'3:4',imageModel:'h3_image',megapixels:1,imageMode:'generate'},
  {tab:'image',prompt:'A minimalist poster of mountain ridges at dusk, a bold title reading “HIGH TIDE”.',aspectRatio:'9:16',imageModel:'ideogram',megapixels:1,imageMode:'generate'}
]
export function ToolLibrary({mode}:{mode:'assistant'|'recipes'}){
 const [text,set]=useState(()=>readLocalJson<string>('v12:assistant',''))
 const [target,change]=useState<'video'|'image'|'ideogram'>('video')
 const [list,show]=useState(()=>readLocalJson<Recipe[]>(recipesKey,[]))
 const [name,update]=useState('')
 const [ask,confirm]=useState(-1)
 const toast=useStudioStore(s=>s.pushToast),go=useStudioStore(s=>s.setHomeSection),load=useStudioStore(s=>s.applyQuickPrefill)
 useEffect(()=>{writeLocalJson('v12:assistant',text)},[text])
 function store(next:Recipe[]){
   try{localStorage.setItem(studioKey(recipesKey),JSON.stringify(next));show(next);confirm(-1);return true}
   catch{toast('error','无法保存配方，请检查本机存储空间');return false}
 }
 function save(){
   const data=readLocalJson<Record<string,unknown>>(draftKey,{})
   if(!data.tab){toast('info','请先在快速创作里设置一次参数，再到这里保存配方。');return}
   if(!name.trim())return
   if(list.some(x=>x.name===name.trim())){toast('error','已有同名配方，请更换名称');return}
   if(store([{name:name.trim(),created:Date.now(),data},...list]))update('')
 }
 function useRecipe(r:Recipe){
   try{
     const key=studioKey(draftKey),old=localStorage.getItem(key)
     if(old)localStorage.setItem(studioKey('v12:prior-draft'),old)
     localStorage.setItem(key,JSON.stringify({...r.data,selectedId:null}))
     go('quick')
   }catch{toast('error','未能安全保存当前草稿，请检查本机存储空间')}
 }
 return mode==='assistant'?<div className="v12-side">
   <h2>提示词助手</h2><p>使用当前算力端的提示词模型。可先扩写、润色或翻译，再带入创作台。</p>
   <div className="v12-row">{(['video','image','ideogram'] as const).map((k,i)=><button key={k} aria-pressed={target===k} onClick={()=>change(k)}>{['H3 视频','H3 图像','Ideogram'][i]}</button>)}</div>
   <textarea rows={10} value={text} onChange={e=>set(e.target.value)} placeholder="写下场景、人物和镜头动作…"/>
   <div className="v12-row"><PromptOptimizeButton kind={target} value={text} onChange={set}/>
   <button className="primary" disabled={!text.trim()} onClick={()=>load({tab:target==='video'?'video':'image',prompt:text,imageModel:target==='ideogram'?'ideogram':'h3_image'})}>带入快速创作<ArrowRight/></button></div>
 </div>:<div className="v12-layout">
   <div className="v12-side"><h2>保存快速创作配方</h2><p>保存上一次快速创作的草稿、参数和素材路径。每个工作区独立管理，素材文件保留在原处。</p>
     <input value={name} onChange={e=>update(e.target.value)} placeholder="新配方名称" maxLength={60}/>
     <button className="primary" disabled={!name.trim()} onClick={save}><Plus/>存入配方库</button>
     <button onClick={()=>go('quick')}>调整快速创作参数<ArrowRight/></button>
     {readLocalJson<Record<string,unknown>>('v12:prior-draft',{}).tab!=null&&<button onClick={()=>useRecipe({name:'备份',created:0,data:readLocalJson('v12:prior-draft',{})})}>恢复载入前草稿</button>}
   </div>
   <section className="v12-stage"><h2>内置示例</h2><div className="v12-row">{defaults.map((r,i)=><button key={i} onClick={()=>load(r)}><BookOpen/>{['极简短片','H3 摄影','文字海报'][i]}</button>)}</div>
   <h2>我的配方</h2>{!list.length&&<p>暂无个人配方。载入配方后可以继续修改，不会自动提交。</p>}
   {list.map((x,i)=><div key={x.created} className="v12-row"><button onClick={()=>useRecipe(x)}>{x.name} · {new Date(x.created).toLocaleDateString()}<ArrowRight/></button><button onClick={()=>ask===i?store(list.filter(a=>a!==x)):confirm(i)}><Trash2/>{ask===i?'确认移除':'移除'}</button></div>)}
   </section>
 </div>
}
