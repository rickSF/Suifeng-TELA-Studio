import { useState, useEffect } from 'react'
import { ArrowRight, BadgePlus, Clapperboard, Image } from 'lucide-react'
import { useStudioStore } from '@/stores/useStudioStore'
import { enqueue } from '@/stores/renderQueue'
import { snapMinimaxFrames, framesToSeconds } from '@/shared/lib/directorHelpers'
import { readLocalJson, writeLocalJson } from '@/shared/lib/studioStorage'
import type { QuickVideoRequest } from '@/shared/types/director'
import { isCloud, isNativeHost } from '@/shared/lib/compute'
import { PromptOptimizeButton } from '@/features/kit/KitUi'

export function SimpleCreate(){
  const [picture, choose] = useState(false)
  const [text, change] = useState(()=>readLocalJson('v12:simple:prompt',''))
  const [ratio, frame] = useState('16:9')
  const [duration, length] = useState(3)
  const [submitted, remember] = useState('')
  const doctor = useStudioStore(s=>s.doctor)
  const go = useStudioStore(s=>s.setHomeSection)
  const advanced = useStudioStore(s=>s.applyQuickPrefill)
  const inv = doctor?.inventory
  const ready = picture ? inv?.hasH3Image && inv.hasImageVae && inv.hasTextEncoder : inv?.videoReady
  const frames = snapMinimaxFrames(duration,24)
  const detail = picture ? 'H3 · 1 MP' : 'H3 标准 · 无音轨 · '+frames+' 帧 · 约 '+framesToSeconds(frames,24)+' 秒'
  const shared = { prompt:text.trim(), aspectRatio:ratio, refImagePaths:[], seed:null }
  const clip:QuickVideoRequest = { ...shared, durationSec: duration, preset:'standard', audioMode:'mute', refMode:'none',
    refVideoPaths:[], refAudioPaths:[], firstFramePath:null, lastFramePath:null, latentUpscale:false, codecOpsd:false }
  const still = { ...shared, secondPass:false, megapixels:1, sourceImagePath:null } as const
  useEffect(()=>{writeLocalJson('v12:simple:prompt',text)},[text])
  function send(){
    if(!text.trim() || !ready)return
    const id = enqueue([{title:text.trim(),detail: ratio+' · '+detail, projectName:'极简生成',work:picture?
      {kind:'image',request:{...still,model:'h3_image',mode:'generate'}} : {kind:'video',request:clip}}])
    if(id)remember(id)
  }
  return <div className="v12-layout">
    <section className="v12-side">
      <h2>极简生成</h2>
      <p>只使用下方设置，不会套用上次的参考素材和角色卡。</p>
      <div className="v12-row">
        <button aria-pressed={!picture} onClick={()=>choose(false)}><Clapperboard/>视频</button>
        <button aria-pressed={picture} onClick={()=>choose(true)}><Image/>图片</button>
      </div>
      <div className="v12-section"><h3>画幅</h3><div className="v12-row">{['16:9','9:16','1:1'].map(v=><button key={v} aria-pressed={ratio===v} onClick={()=>frame(v)}>{v}</button>)}</div></div>
      {!picture&&<div className="v12-section"><h3>目标时长</h3><div className="v12-row">{[3,5,10].map(v=><button key={v} aria-pressed={v===duration} onClick={()=>length(v)}>{v} 秒</button>)}</div></div>}
      <p>{detail}</p>
      <button onClick={()=>void advanced(picture?{...still,tab:'image',imageMode:'generate',imageModel:'h3_image'}:{...clip,tab:'video'})}>带入专业参数页<ArrowRight/></button>
    </section>
    <section className="v12-stage">
      <div className="v12-stage-head"><h2>画面描述</h2><PromptOptimizeButton kind={picture?'image':'video'} value={text} onChange={change}
        video={picture?undefined:{durationSec:duration,fps:24,muted:true,refs:[]}}/></div>
      <textarea aria-label="画面描述" rows={8} value={text} onChange={e=>change(e.target.value)} placeholder="写下主体、场景、动作和镜头。例如，橘猫跳上窗台，阳光照亮胡须，镜头缓慢推进。"/>
      <p>{isCloud()?'当前云端':isNativeHost()?'本机':'当前网页服务'} · {doctor?.gpuName||'正在检测显卡'} · {ratio} · {detail}</p>
      {!ready&&<div role="alert">{picture?'请检查 H3 图片主模型、文本编码器和图像 VAE。':'请检查 H3 视频主模型、文本编码器和视频 VAE。'} <button onClick={()=>go('models')}>去模型中心</button></div>}
      <div className="v12-row"><button className="primary" disabled={!ready||!text.trim()} onClick={send}><BadgePlus/>加入队列</button>
        {submitted&&<button onClick={()=>go('queue')}>查看任务</button>}<button onClick={()=>go('history')}>查看作品</button></div>
    </section>
  </div>
}
