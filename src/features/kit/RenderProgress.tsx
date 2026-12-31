import {useEffect,useState} from 'react'
import type {MagiJob} from './magi2'

const phases:Record<string,string>={load:'加载模型',encode:'编码提示词与素材',sample:'采样',decode:'解码音视频',save:'保存成片'}
function clock(n:number){
  const t=Math.max(0,Math.floor(n))
  return [Math.floor(t/3600),Math.floor(t/60)%60,t%60].map(x=>String(x).padStart(2,'0')).join(':')
}
type Props={progress?:MagiJob['progress'];live?:{progress:number;phaseLabel:string;elapsedS:number};state:string;started:number;canStop:boolean;stopping:boolean;stop:()=>void}
export function RenderProgress({progress:p,live,started,canStop,stopping,stop}:Props){
  const [now,setNow]=useState(Date.now)
  const [sync,setSync]=useState(Date.now)
  useEffect(()=>{setSync(Date.now())},[p,live])
  useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return ()=>clearInterval(timer)},[])
  const age=Math.max(0,(now-sync)/1000)
  const elapsed=p?p.elapsed+age:Math.max((now-started)/1000,live?.elapsedS??0)
  const pct=Math.max(0,Math.min(100,p?100*p.step/Math.max(1,p.steps):live?.progress??0))
  const eta=p?p.eta==null?null:p.eta-age:live&&pct>0&&pct<100?live.elapsedS*(100-pct)/pct-age:null
  const phase=stopping?'正在取消':p?phases[p.stage]??'处理中':live?.phaseLabel||'准备中'
  return <div className="mx-2 grid shrink-0 gap-2 rounded-lg border border-[var(--studio-border)] bg-[var(--studio-surface)] px-4 py-3 text-sm tabular-nums">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong>{phase}　{p?'采样 '+p.step+' / '+p.steps+' 步 · ':''}{Math.floor(pct)}%</strong>
      <button type="button" onClick={stop} disabled={!canStop||stopping} className="rounded-md border border-red-500/40 px-3 py-1 text-red-500 disabled:opacity-50">{stopping?'正在取消…':canStop?'取消生成':'等待可取消'}</button>
    </div>
    <progress className="h-2 w-full accent-[var(--studio-accent)]" max={100} value={pct} aria-label="生成进度"/>
    <div className="flex flex-wrap justify-between gap-1 text-xs text-muted-foreground">
      <span>已用 {clock(elapsed)}</span>
      <span>{p?'采样':''}预计剩余 {stopping?'—':p&&p.step===p.steps?'00:00:00':eta!=null&&eta>0?clock(Math.ceil(eta)):'估算中'}</span>
    </div>
  </div>
}
