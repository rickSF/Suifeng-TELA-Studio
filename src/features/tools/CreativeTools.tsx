import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, AudioLines, BadgePlus, BookOpen, Brush, Check, ChevronRight, CirclePlus, Columns2, Film, ListOrdered, Maximize, Paintbrush, RefreshCw, ScanFace, Sparkles, Upload, UserRound, X } from 'lucide-react'
import { MaskEditorModal } from '@/features/director/MaskEditorModal'
import { PromptOptimizeButton } from '@/features/kit/KitUi'
import { useStudioStore } from '@/stores/useStudioStore'
import { enqueue, pending, useQueue, type ToolRequest } from '@/stores/renderQueue'
import { buildMediaUrl, telaApi } from '@/shared/lib/telaBridge'
import { readLocalJson, writeLocalJson } from '@/shared/lib/studioStorage'
import type { QuickOutputItem } from '@/shared/types/director'
import { SimpleCreate } from './SimpleCreate'
import { ToolLibrary } from './ToolLibrary'
import { CardActions } from './CardActions'
import './creative.css'

const tabs = [
  ['facefix', '脸部修复', ScanFace], ['inpaint', '局部重绘', Brush], ['refmod', 'RefMod 角色卡', UserRound],
  ['dub', '视频配音', AudioLines], ['assistant', '提示词助手', Sparkles], ['recipes', '配方库', BookOpen], ['simple', '极简生成', Film]
] as const
type Tab = typeof tabs[number][0]
type Mode = ToolRequest['kind']
const video = (p:string) => /\.(mp4|mkv|webm|mov|avi)$/i.test(p)
const title = (kind:string) => tabs.find(([key])=>key===kind)?.[1] || '创作工具'
const nameOf = (s:string) => s.split(/[\\/]/).pop()
type Draft = {canvas:string; mask:string; refs:string[]; prompt:string; name:string;description:string;concept:string
  retention:number;dtype:string;grow:number;feather:number;denoise:number;invert:boolean;steps:number;seed:string;
  batch:boolean;frames:string;maxSeconds:string;size:string}
const defaults:Draft = {canvas:'',mask:'',refs:[],prompt:'',name:'',description:'',concept:'',retention:0.8,dtype:'f16',
  feather:8,grow:4,denoise:0.55,invert:false,steps:12,seed:'',batch:false,frames:'',maxSeconds:'',size:''}
const defaultPrompt='自然修复面部细节，保持人物身份、表情、发型和原有光线，肤质真实。'
function readDraft(kind:Mode):Draft {
  const draft = readLocalJson<Partial<Draft>>('v12:tool:'+kind,{})
  return {...defaults,prompt:kind==='facefix'?defaultPrompt:'',...draft}
}
function Frame({path,label}:{path:string;label:string}) {
  return <figure className="v12-frame">{video(path)
    ? <video src={buildMediaUrl(path)} controls playsInline preload="metadata" />
    : <img src={buildMediaUrl(path)} alt={label} />}<figcaption>{label}</figcaption></figure>
}
function Block({label,children}:{label:string;children:ReactNode}) {
  return <div className="v12-section"><div className="v12-caption">{label}</div>{children}</div>
}
function Slider({label,value,min=0,max=1,step=.01,set}:{label:string;value:number;min?:number;max?:number;step?:number;set:(x:number)=>void}) {
  return <label className="v12-range"><span>{label}</span><input type="range" min={min} max={max} step={step} value={value} onChange={e=>set(+e.target.value)}/><b>{step===1?value:value.toFixed(2)}</b></label>
}
const aliases:Record<Tab,string> = {
  facefix:'facefix 人脸精修 修脸 人脸修复', inpaint:'inpaint 遮罩 蒙版 局部重画', refmod:'角色固定卡 身份 人物模型',
  dub:'dub 换音轨 重新配音', assistant:'prompt 优化 润色 扩写 翻译', recipes:'presets 配方 模板 参数', simple:'simple 极简生成 入门'
}

export function CreativeTools({onNew, onHelp}:{onNew?:()=>void;onHelp?:()=>void}={}) {
  const [query,search]=useState('')
  const recentProjects=useStudioStore(s=>s.projects)
  const openProject=useStudioStore(s=>s.openProject)
  const q=query.trim().toLowerCase()
  const [tab,select]=useState<Tab>(()=>{const k=readLocalJson<string>('v12:active','facefix');return tabs.find(x=>x[0]===k)?.[0]||'facefix'})
  const go=useStudioStore(s=>s.setHomeSection)
  const quick=useStudioStore(s=>s.applyQuickPrefill)
  const count=useQueue(q=>q.rows.filter(pending).length)
  const shortcuts:[string,string,()=>void][]=[
    ['快速创作','图片 视频 生成 生图 工作坊 generate',()=>go('quick')],
    ['高清放大','超分 relayvsr seedvr2 upscale',()=>void quick({tab:'upscale'})],
    ['新建故事板','故事板 分镜 storyboard 项目',onNew||(()=>go('projects'))],
    ['最近故事板','项目 分镜 导演台 storyboard',()=>go('projects')],
    ['音色配音与字幕','语音识别 asr tts 克隆 音频',()=>go('audio')],
    ['AI 导演 MV','音乐 mv 歌曲',()=>go('mv')],
    ['任务队列','运行 进度 queue',()=>go('queue')],
    ['生成历史','作品 收藏 标签 history',()=>go('history')],
    ['模型中心','共享 下载 权重 model',()=>go('models')],
    ['系统设置','显存 诊断 服务 日志 算力 仙宫云 晨羽 settings',()=>go('settings')],
    ['使用教程','帮助 help',onHelp||(()=>go('about'))]
  ]
  const found = [...tabs.map(([k,label])=>[label, aliases[k], ()=>{select(k);writeLocalJson('v12:active',k)}] as [string,string,()=>void]),
    ...shortcuts,...(recentProjects||[]).map(p=>['工程 · '+p.title,'项目 故事板',()=>{void openProject(p.id)}] as [string,string,()=>void])]
    .filter(([name,terms])=>(name+' '+terms).toLowerCase().includes(q)).slice(0,16)
  const chooseTool=(fn:()=>void)=>{search('');fn()}
  return <div className="v12-studio"><div className="v12-wrap">
    <header><div><h1>创作工具</h1><p>直接处理素材，或将结果带回导演台继续创作。</p></div>
      <div className="v12-row"><input type="search" placeholder="查找工具或工程" aria-label="查找工具或工程" value={query}
       onChange={e=>search(e.target.value)} onKeyDown={e=>{if(e.nativeEvent.isComposing)return
         if(e.key==='Escape')search('')
         if(e.key==='Enter'&&found[0])chooseTool(found[0][2])}}/>
       <button onClick={()=>go('queue')}><ListOrdered/>任务队列 <b>{count}</b></button></div></header>
    {q&&<div className="v12-row v12-find" aria-live="polite">{found.length?found.map(([label,,fn],i)=><button key={i} onClick={()=>chooseTool(fn)}>{label}</button>):<p>没有找到，试试「修脸」「故事板」或 RefMod。</p>}</div>}
    <nav aria-label="创作工具">{tabs.map(([key,label,Icon])=><button key={key} aria-pressed={tab===key} onClick={()=>{select(key);writeLocalJson('v12:active',key)}}><Icon/>{label}</button>)}</nav>
    {tab==='simple'?<SimpleCreate/>:tab==='assistant'||tab==='recipes'?<ToolLibrary key={tab} mode={tab}/>:<Editor key={tab} kind={tab}/>}
    <div className="v12-row v12-other"><span>更多工具</span>
      <button onClick={()=>quick({tab:'upscale'})}><Maximize/>高清放大</button>
      {onNew&&<button onClick={onNew}><BadgePlus/>新建故事板</button>}
      <button onClick={()=>go('projects')}><Film/>最近故事板与导演台</button>
      <button onClick={()=>go('audio')}><AudioLines/>音色克隆与字幕</button>
      <button onClick={()=>go('mv')}><Sparkles/>AI 导演 MV</button>
      {onHelp&&<button onClick={onHelp}><BookOpen/>使用教程</button>}</div>
  </div></div>
}
function Editor({kind}:{kind:Mode}){
  const [d,update]=useState(()=>readDraft(kind))
  const set=(partial:Partial<Draft>)=>update(old=>({...old,...partial}))
  useEffect(()=>{writeLocalJson('v12:tool:'+kind,d)},[kind,d])
  useEffect(()=>{
    const incoming=readLocalJson<{path?:string;kind?:string}>('v12:take-in',{})
    if(incoming.kind===kind&&incoming.path&&/^(outputs|projects)\//.test(incoming.path)&&!incoming.path.split('/').includes('..')){
      const path=incoming.path
      writeLocalJson('v12:take-in',{})
      if(kind==='refmod'){
        if(d.refs.length>=16&&!d.refs.includes(path)){
          warn('已有 16 份素材，未替换原有参考。请移除一份后再从历史添加。')
          return
        }
        update(old=>({...old,refs:[...new Set([...old.refs,path])]}))
      }else{
        set({canvas:path,mask:''});showResult(undefined);toggleMask(false);remember('')
      }
    }
  },[kind])
  const [busy,lock]=useState(false), [paint,openPaint]=useState(false), [error,warn]=useState('')
  const [history,recent]=useState<QuickOutputItem[]>([])
  const [showMask,toggleMask]=useState(false)
  const [submitted,remember]=useState('')
  const once=useRef(false)
  const card=kind==='refmod', dub=kind==='dub', repair=!card&&!dub
  const latest=useQueue(s=>s.tool)
  const [batchIds,setBatchIds]=useState<string[]>([])
  const rows=useQueue(s=>s.rows)
  const batch=rows.filter(r=>batchIds.includes(r.id))
  const failed=batch.filter(r=>r.phase==='failed')
  const row=useQueue(s=>s.rows.find(r=>r.id===submitted))
  const isVideo=video(d.canvas)
  const same=latest?.request.kind===kind&&latest.request.canvas===d.canvas
  const [result,showResult]=useState<QuickOutputItem|undefined>(same?latest?.item:undefined)
  const go=useStudioStore(s=>s.setHomeSection)
  const prefill=useStudioStore(s=>s.applyQuickPrefill)
  const cards=useStudioStore(s=>s.refmodInfos)
  const refresh=useStudioStore(s=>s.refreshModels)
  const toast=useStudioStore(s=>s.pushToast)
  useEffect(()=>{
    let disposed=false
    if(card)void refresh().catch(()=>{})
    void telaApi.listQuickOutputs().then(items=>{if(!disposed)recent(items.filter(i=>!dub||video(i.relPath)))}).catch(()=>{})
    return ()=>{disposed=true}
  },[latest,card,refresh,dub])
  useEffect(()=>{
    if(!card && latest?.request.kind===kind && latest.item && latest.request.canvas===d.canvas &&
        (!submitted||latest.id===submitted))showResult(latest.item)
    else if(!same)showResult(undefined)
  },[latest,kind,d.canvas,card,same,submitted])
  function put(paths:string[],asMask=false) {
    if(!paths.length)return
    warn('')
    if(asMask){set({mask:paths[0]});toggleMask(true);showResult(undefined);return}
    if(card){
      const refs=[...new Set([...d.refs,...paths])]
      if(refs.length>16){warn('每组最多 16 份参考素材，请分组制作。');return}
      set({refs});return
    }
    set({canvas:paths[0],mask:''});toggleMask(false);showResult(undefined);remember('')
  }
  async function pick(asMask=false){
    if(once.current)return
    once.current=true;lock(true);warn('')
    try{
      const paths=await telaApi.pickMediaFiles(dub?'video':'visual',card&&!asMask)
      if(asMask&&paths[0]&&video(paths[0])&&!/\.mp4$/i.test(paths[0])) throw Error('动态蒙版请使用 MP4 文件')
      const staged:string[]=[]
      for(const p of paths)staged.push(await telaApi.stageQuickInput(p))
      put(staged,asMask)
    }catch(e){warn(String(e))}finally{lock(false);once.current=false}
  }
  const hint=card?(!d.refs.length?'请添加角色参考图片或视频':!d.name.trim()?'请填写角色卡名称':'')
    :!d.canvas?'请选择原始素材':repair&&!d.mask?'请先绘制或导入蒙版':!d.prompt.trim()?'请填写提示词':''
  const submit=()=>{
    if(busy||hint)return
    const requests:ToolRequest[]=card?(d.batch?d.refs.map(x=>[x]):[d.refs]).map((refs,i)=>({
        kind,refs,name:d.name.trim()+(d.batch?'_'+String(i+1).padStart(2,'0'):''),
        description:d.description.trim(),concept:d.concept.trim(),dtype:d.dtype,retention:d.retention,
        mask:d.mask||undefined,size:d.size?+d.size:undefined,frames:d.frames&&refs.some(video)?+d.frames:undefined,
        maxSeconds:d.maxSeconds&&refs.some(video)?+d.maxSeconds:undefined
    })):[{kind,canvas:d.canvas,prompt:d.prompt.trim(),seed:d.seed?+d.seed:undefined,steps:d.steps,
         ...(repair?{mask:d.mask,grow:d.grow,feather:d.feather,denoise:d.denoise,invert:d.invert}:{})}]
    const id=enqueue(requests.map(request=>({title:request.name||request.prompt||title(kind),projectName:'创作工具',
      detail:card?request.refs!.length+' 份参考 · '+d.dtype.toUpperCase():nameOf(d.canvas)||'',
      work:{kind,request}})))
    if(id){
      const all=useQueue.getState().rows
      const first=all.findIndex(row=>row.id===id)
      setBatchIds(requests.length>1&&first>=0 ? all.slice(first,first+requests.length).map(r=>r.id) : [])
      remember(id);warn('');showResult(undefined);toggleMask(false)
    }
  }
  const choose=(path:string)=><button className="v12-clear" title="移除素材" onClick={()=>set({refs:d.refs.filter(s=>s!==path)})}><X/></button>
  return <div className="v12-layout"><section className="v12-side">
    <h2>{title(kind)}</h2>
    <p>{card?'将参考图或视频编译成可跨项目使用的角色卡。':dub?'保留原画面，用提示词描述对白、语气和环境声。':kind==='facefix'?'涂出需要修复的脸部区域，保留其他部分。':'用蒙版指定需要改变的区域，白色重绘，黑色保留。'}</p>
    <Block label={card?'参考素材 · '+d.refs.length+'/16':dub?'原视频':'原始素材'}>
      <div className="v12-row"><button disabled={busy} onClick={()=>void pick()}><Upload/>{d.canvas?'更换素材':card?'添加素材':dub?'选择视频':'选择图片或视频'}</button>
      <select aria-label="从历史选择" value="" disabled={busy} onChange={e=>put([e.target.value])}><option value="">从历史选择</option>{history.map(i=><option key={i.id} value={i.relPath}>{i.prompt?.slice(0,26)||nameOf(i.relPath)}</option>)}</select></div>
      {card&&d.refs.length>0&&<div className="v12-refs">{d.refs.map((path,i)=><div key={path}><Frame path={path} label={'参考 '+(i+1)}/>{choose(path)}</div>)}</div>}
      {!card&&d.canvas&&<p className="v12-file">{nameOf(d.canvas)}</p>}
    </Block>
    {!dub&&<Block label={card?'参考蒙版 · 可选':'蒙版'}>
      <div className="v12-row">{repair&&<button disabled={!d.canvas||isVideo||busy} onClick={()=>openPaint(true)}><Paintbrush/>{d.mask?'编辑蒙版':'绘制蒙版'}</button>}
        <button disabled={busy||(!card&&!d.canvas)} onClick={()=>void pick(true)}><Upload/>导入蒙版</button>
        {d.mask&&<button onClick={()=>{set({mask:''});toggleMask(false)}}><X/>清除</button>}</div>
      {d.mask&&<p className="v12-file">{nameOf(d.mask)}</p>}
      {repair&&isVideo&&<p>请导入同尺寸的静态遮罩，或帧率和帧数都与原片一致的 MP4 动态遮罩。</p>}
    </Block>}
    {card?<><Block label="角色卡名称"><input maxLength={54} placeholder="例如  林溪" value={d.name} onChange={e=>set({name:e.target.value})}/>
      <input placeholder="描述 · 可选" value={d.description} maxLength={1000} onChange={e=>set({description:e.target.value})}/>
      <label className="v12-check"><input type="checkbox" checked={d.batch} onChange={e=>set({batch:e.target.checked})}/>每份素材单独制卡，自动编号</label>
    </Block>
    <Slider label="保留度" value={d.retention} set={retention=>set({retention})}/>
    <details><summary>编码与视频采样</summary>
      <div className="v12-row"><select aria-label="编码精度" value={d.dtype} onChange={e=>set({dtype:e.target.value})}>{['f16','bf16','f32'].map(x=><option key={x}>{x}</option>)}</select>
      <input placeholder="概念 · 可选" value={d.concept} onChange={e=>set({concept:e.target.value})}/></div>
      <input type="number" placeholder="分辨率 MP · 自动" min="0.1" max="4" step=".1" value={d.size} onChange={e=>set({size:e.target.value})}/>
      {d.refs.some(video)&&<div className="v12-row"><input type="number" min="1" max="361" placeholder="采样帧数" value={d.frames} onChange={e=>set({frames:e.target.value})}/><input type="number" min=".1" max="30" step=".1" placeholder="最长秒数" value={d.maxSeconds} onChange={e=>set({maxSeconds:e.target.value})}/></div>}
    </details></>:<>
    <Block label={dub?'音频提示词':'重绘提示词'}>
      <textarea rows={4} value={d.prompt} onChange={e=>set({prompt:e.target.value})} placeholder={dub?'描述人物说话的内容、语气与背景音':'描述希望保留的特征和需要修改的部分'}/>
      <div className="v12-row"><PromptOptimizeButton value={d.prompt} onChange={prompt=>set({prompt})} kind={isVideo?'video':'image'}
        image={{mode:kind,source:d.canvas,refs:[],mask:dub?null:d.mask||null,...(!dub && d.mask && d.invert ? {invert:true} : {})}}/>
      {kind==='facefix'&&<button onClick={()=>set({prompt:defaultPrompt})}>恢复修复提示</button>}</div>
    </Block>
    {repair&&<Slider label="重绘强度" min={.05} value={d.denoise} set={denoise=>set({denoise})}/>}
    <details><summary>更多生成参数</summary>
      {repair&&<><Slider label="扩张" max={128} step={1} value={d.grow} set={grow=>set({grow})}/>
        <Slider label="羽化" max={256} step={1} value={d.feather} set={feather=>set({feather})}/>
        <label className="v12-check"><input type="checkbox" checked={d.invert} onChange={e=>set({invert:e.target.checked})}/>反转蒙版</label></>}
      <Slider label="步数" min={1} max={60} step={1} value={d.steps} set={steps=>set({steps})}/>
      <input type="number" min={0} placeholder="随机种子 · 留空自动" value={d.seed} onChange={e=>set({seed:e.target.value})}/>
    </details></>}
    {error&&<div role="alert">{error}</div>}
    <div className="v12-bottom"><button className="primary" onClick={submit} disabled={busy||!!hint}><BadgePlus/>{busy?'正在暂存素材…':(card&&d.batch?'批量加入队列':'加入队列')}</button>
      {hint&&<p>{hint}</p>}{batchIds.length>1?<button onClick={()=>go('queue')}>查看批量任务 · 完成 {batch.filter(r=>r.phase==='done').length}/{batchIds.length}{failed.length?' · 失败 '+failed.length:''}<ChevronRight/></button>:row&&<button onClick={()=>go('queue')}>{row.phase==='done'?'已完成':row.phase==='failed'?'处理失败':row.phase==='running'?'正在处理':'查看任务'}<ChevronRight/></button>}</div>
    </section>
    <section className="v12-stage">
      <div className="v12-stage-head"><h2>{card?'我的角色卡':result?'处理前后对照':'素材预览'}</h2>
      {card?<button onClick={()=>void refresh()}><RefreshCw/>刷新</button>:d.mask&&<button aria-pressed={showMask} onClick={()=>toggleMask(!showMask)}><Columns2/>{showMask?'关闭蒙版对照':'查看蒙版'}</button>}</div>
      {card?<><CardActions refresh={refresh}/>
        {latest?.cardName&&<p className="v12-success"><Check/>已生成角色卡　{latest.cardName}</p>}
        {cards.length===0?<div className="v12-empty"><UserRound/><h3>第一张角色卡</h3><p>选择图片或视频，填写名称并加入队列。制作完成后可在快速创作和分镜中选用。</p></div>
        :<div className="v12-cards">{cards.map(c=><div key={c.name}>
        {c.thumbRelPath?<img src={buildMediaUrl(c.thumbRelPath)} alt=""/>:<UserRound size={40}/>}
        <h3 title={c.name}>{c.description||c.name}</h3>
        <p>{c.isExternal?'共享库 · 只读':c.name}</p>
        <button onClick={()=>prefill({tab:'video',refMode:'omni',refmodId:c.name,refmodStrength:1,firstFramePath:null,lastFramePath:null,refImagePaths:[],refVideoPaths:[],refAudioPaths:[]})}>带入视频创作<ArrowRight/></button>
        {!c.isExternal&&<CardActions source={c.name} refresh={refresh}/>}
        </div>)}</div>}
      </>:!d.canvas?<button className="v12-empty" onClick={()=>void pick()} disabled={busy}><CirclePlus/><h3>{dub?'选择一段视频':'选择素材开始创作'}</h3>
        <p>{dub?'重新生成音轨，保留原画面':'支持图片和短视频，也可以从生成历史选择。'}</p></button>
      :<><div className="v12-screen"><Frame path={d.canvas} label={isVideo?'原片':'原图'}/>{showMask&&d.mask?<Frame path={d.mask} label="蒙版"/>:result&&<Frame path={result.relPath} label={title(kind)+'结果'}/>}</div>
      {result&&<div className="v12-row"><span>{result.width} × {result.height}</span>
        <button onClick={()=>{put([result.relPath]);warn('')}}>用结果继续编辑</button>
        <button onClick={()=>prefill({tab:'upscale',upscaleSourcePath:result.relPath})}><Maximize/>高清放大</button>
        <button onClick={()=>go('history')}>生成历史</button></div>}</>}
      {failed.length>0?<div role="alert">{failed.map(r=><p key={r.id}>{r.title} · {r.error}</p>)}请打开任务队列逐项核对。</div>:row?.error&&<div role="alert">{row.error}</div>}
    </section>
    {paint&&<MaskEditorModal open requirePaint title="绘制修复区域" imageUrl={buildMediaUrl(d.canvas)}
      existingMaskUrl={d.mask&&!video(d.mask)?buildMediaUrl(d.mask):null}
      initialGrow={d.grow} initialFeather={d.feather} initialDenoise={d.denoise} onClose={()=>openPaint(false)}
      onSave={async ({maskBlob,grow,feather,denoise})=>{
        try{
          const png=await new Promise<string>((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result).split(',')[1]);r.onerror=()=>reject(Error('蒙版读取失败'));r.readAsDataURL(maskBlob)})
          const saved=await telaApi.runCreativeTool({kind:'mask',png})
          if(!('relPath' in saved))throw Error('未取得蒙版路径')
          set({mask:saved.relPath,feather,grow,denoise});toggleMask(true);showResult(undefined);openPaint(false);warn('')
        }catch(e){toast('error',String(e));throw e}
      }}/>}
  </div>
}
