'use strict';
const $ = id => document.getElementById(id);
const names = {cancelling:'正在取消',cancelled:'已取消',running:'正在生成', done:'已完成', failed:'生成失败'};
const video = document.querySelector('video');
let selected = '', busy = true, sending = false, retry = '', generation = 0;
function random() { $('seed').value = crypto.getRandomValues(new Uint32Array(1))[0] & 0x7fffffff; }
function count() { $('count').textContent = $('prompt').value.length + ' / 1200'; retry = ''; }
$('example').onclick=()=>{ $('prompt').value='A paper boat drifts down a narrow stream in a sunlit forest. The camera follows slowly at water level as tree shadows ripple across the water.'; count(); };
$('random').onclick=()=>{ random(); retry=''; };
$('prompt').oninput=$('seed').oninput=count;
random();
async function api(path,options={}) {
  const r = await fetch('/magi2/'+path,{cache:'no-store',credentials:'same-origin',redirect:'error',...options});
  if (r.status===401) throw new Error('会话已失效，请返回 V12 工作台登录。');
  if (!r.headers.get('Content-Type')?.includes('application/json')) throw new Error('连接暂时中断，请等待重连。');
  const data=await r.json();
  if (!r.ok) throw new Error(data.error || '服务暂不可用');
  return data;
}
function show(job) {
  selected=job?.id||'';
  const ready=job?.state==='done';
  video.hidden=!ready;
  $('empty').hidden=ready;
  $('download').hidden=!ready;
  if (ready) {
    const src='/magi2/video/'+job.id;
    if (video.getAttribute('src')!==src) video.src=src;
    $('download').href=src;
  } else {
    if (video.hasAttribute('src')) {video.removeAttribute('src'); video.load();}
    $('head').textContent=job?names[job.state]:'等待第一段视频';
    $('message').textContent=job?.state==='failed'?'请核对模型和显存后重试':job?.state==='cancelled'?'已取消，可重新提交':'生成后在这里预览和下载';
  }
  $('caption').textContent=job?'种子 '+job.seed+'　·　'+Math.max(0,(job.finished||Math.floor(Date.now()/1000))-job.started)+' 秒':'';
  for (const b of $('list').children) b.classList.toggle('selected',b.dataset.id===selected);
}
let live=null,seen=0,stopping=false;
function clock(s){
  s=Math.max(0,Math.round(s));
  return [Math.floor(s/3600),Math.floor(s/60)%60,s%60].map(n=>String(n).padStart(2,'0')).join(':');
}
function paint(){
  $('running').hidden=!live;
  if(!live)return;
  const p=live.progress, age=(Date.now()-seen)/1000;
  const pending=stopping||live.state==='cancelling';
  $('cancel').disabled=pending;
  $('cancel').textContent=pending?'正在取消…':'取消生成';
  const pct=Math.floor(100*p.step/p.steps);
  $('stage').textContent=({load:'加载模型',encode:'编码素材',sample:'采样',decode:'解码',save:'保存'})[p.stage]+' · '+p.step+'/'+p.steps+' 步 · '+pct+'%';
  if(p.kernels) $('stage').textContent+=' · 原版 '+p.kernels[0]+' / SAGE '+p.kernels[1]+' / SOL '+p.kernels[2];
  $('meter').value=pct;
  $('elapsed').textContent='已用 '+clock(p.elapsed+age);
  $('eta').textContent='采样预计剩余 '+(pending?'—':pct===100?'00:00:00':p.eta>age?clock(p.eta-age):'估算中');
}
setInterval(paint,1000);
$('cancel').onclick=async()=>{
  if(!live||stopping)return;
  stopping=true;paint();
  try{await api('cancel/'+live.id,{method:'POST',headers:{'Content-Type':'application/json','X-Studio-Magi':'1'},body:'{}'})}
  catch(e){$('notice').textContent=e.message}
  finally{stopping=false;await refresh()}
};
async function refresh() {
  const serial=++generation;
  try {
    const {busy:using,jobs,ready}=await api('status');
    if(serial!==generation)return;
    busy=using||!ready;
    live=jobs.find(j=>j.progress&&['cancelling','running'].includes(j.state));seen=Date.now();paint();
    $('badge').textContent=!ready?'模型准备中':busy?'GPU 忙碌':'已连接';
    $('list').replaceChildren(...jobs.map(job=>{
      const b=document.createElement('button'); b.dataset.id=job.id;
      for(const text of [new Date(job.started*1000).toLocaleTimeString(),job.seed,names[job.state]]) {
        const s=document.createElement('span');s.textContent=text;b.append(s);
      }
      b.onclick=()=>show(job);
      return b;
    }));
    show(jobs.find(j=>j.id===selected)||jobs[0]);
  } catch(e) {
    if(serial!==generation)return;
    busy=true;
    $('badge').textContent='连接中断';
    $('notice').textContent=e.message;
  }
  $('send').disabled=sending||busy;
}
let picks=[],urls=[];
function updateMedia(){
  retry='';
  urls.forEach(url=>URL.revokeObjectURL(url));urls=[];
  const seq={image:0,audio:0,video:0};
  picks=[...Array.from($('first').files,file=>({kind:'first',file})),...Array.from($('refs').files,file=>({kind:file.type.split('/')[0],file}))];
  $('tags').replaceChildren(...picks.map(({file,kind})=>{
    const cell=document.createElement('div');
    const el=document.createElement(kind==='video'||kind==='audio'?kind:'img');
    const url=URL.createObjectURL(file);urls.push(url);el.src=url;el.controls=true;
    const b=document.createElement('button');b.type='button';
    const tag=kind==='first'?'首帧':'@'+kind[0].toUpperCase()+kind.slice(1)+(++seq[kind]);
    b.textContent=tag;b.disabled=kind==='first';
    b.onclick=()=>{$('prompt').value+=' '+tag+' ';count()};
    cell.append(el,b);return cell;
  }));
}
$('first').onchange=$('refs').onchange=updateMedia;
$('profile').onchange=$('seconds').oninput=count;
function profileSettings(mode) {
  return mode==='preview'
    ? {fps:12.5,steps:8,spark:false,dmd2:true,attention:'native'}
    : {fps:25,steps:16,spark:true,dmd2:false,attention:'native'};
}

$('clear').onclick=()=>{$('first').value=$('refs').value='';updateMedia()};
async function encode({kind,file}){
  return {kind,data:await new Promise((ok,fail)=>{
    const r=new FileReader();r.onload=()=>ok(r.result.split(',')[1]);r.onerror=()=>fail(new Error('素材读取失败'));r.readAsDataURL(file)
  })};
}
$('form').onsubmit=async e=>{
  e.preventDefault();
  if (busy||sending) return;
  sending=true;
  $('send').disabled=true;
  $('notice').textContent='正在检查 GPU…';
  const payload={prompt:$('prompt').value,seed:Number($('seed').value),request:retry||crypto.randomUUID().replaceAll('-','')};
  retry=payload.request;
  try {
    $('inputs').disabled=true;
    if(picks.reduce((n,x)=>n+x.file.size,0)>33554432)throw new Error('素材合计超过 32 MiB');
    if(picks.length)payload.media=await Promise.all(picks.map(encode));
    payload.settings={width:896,height:512,seconds:Number($('seconds').value),shift:7,audioShift:3,...profileSettings($('profile').value)};
    const job=await api('render',{method:'POST',headers:{'Content-Type':'application/json','X-Studio-Magi':'1'},body:JSON.stringify(payload)});
    selected=job.id;
    retry='';
    $('notice').textContent='';
  } catch(err) { $('notice').textContent=err.message; }
  finally { $('inputs').disabled=false;sending=false; await refresh(); }
};
refresh();setInterval(refresh,1500);
