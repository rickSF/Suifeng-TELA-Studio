// Managed WebUI. This layer starts only the two authenticated web builds.
// A platform session is checked in its own origin. No platform key reaches Studio.
const xgc = /^https:\/\/[a-z0-9]{16}-80\.container\.x-gpu\.com$/.test(location.origin)
const cy = /^https:\/\/[0-9a-f]{32}88\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.chenyu\.cn$/.test(location.origin)
const provider = xgc ? 'xgc' : cy ? 'chenyu' : ''
const trusted = !!provider && window.top === window.self
const root = document.getElementById('root')
const auth = document.documentElement.dataset
const flag = 'suifeng.web.signedOut.v1'
const portal = document.createElement('section')
const label = xgc ? '仙宫云' : '晨羽智云'
const buttonUrl = xgc ? 'https://www.xiangongyun.com/console/instance' : 'https://www.chenyu.cn/console'
portal.id = 'studio-portal'
portal.lang = 'zh-CN'
portal.setAttribute('aria-label', '工作台登录')
portal.innerHTML = `<style>
#studio-portal{--ink:#171b26;--panel:white;--muted:#59647a;--stroke:#e0e5ee;--brand:#2056d6;position:fixed;inset:0;z-index:2147483646;display:grid;place-items:center;color:var(--ink);background:#f6f8fb;padding:20px;overflow:auto;font:15px/1.7 system-ui,"Microsoft YaHei",sans-serif}
.dark #studio-portal{--ink:#f2f5fc;--panel:#191e2b;--muted:#b1baca;--stroke:#323c4e;--brand:#4070ef;background:#10141d}
html[data-suifeng-auth="locked"] body>:not(#studio-portal):not(iframe){visibility:hidden!important;pointer-events:none!important}
#studio-portal{pointer-events:auto}
#studio-portal article{width:min(100%,426px);background:var(--panel);border:1px solid var(--stroke);box-shadow:0 12px 38px #17233f0d;border-radius:20px;padding:30px}
#studio-portal header{display:flex;align-items:center;gap:10px;line-height:1.3;font-size:16px;font-weight:680}
#studio-portal svg{height:34px;width:34px;background:var(--ink);color:var(--panel);border-radius:11px;padding:6px}
#studio-portal small{color:var(--muted);font-weight:500;font-size:13px;margin-left:auto}
#studio-portal h1{font-size:21px;line-height:1.45;margin:24px 0 8px;font-weight:650}
#studio-portal p{font-size:14px;color:var(--muted);margin:0;text-wrap:pretty}
#studio-portal nav{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
#studio-portal button,#studio-portal a{margin-top:20px;border-radius:10px;background:var(--brand);color:white;font:600 14px/1.5 system-ui;padding:11px 17px;cursor:pointer;border:1px solid transparent;text-decoration:none}
#studio-portal a:not([hidden])+button{color:var(--ink);background:var(--panel);border-color:var(--stroke)}
#studio-portal button:focus-visible,#studio-portal a:focus-visible{outline:3px solid #6693ed;outline-offset:3px}
#studio-portal [hidden]{display:none!important}
#studio-portal[data-loading] header svg{animation:sfGlow 1.3s ease-in-out infinite alternate}
@keyframes sfGlow{from{opacity:.48}to{opacity:1}}
@media(prefers-reduced-motion:reduce){#studio-portal[data-loading] header svg{animation:none}}
</style><article>
<header><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2v20M2 12h20M5 5l14 14M5 19L19 5" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"/></svg>随风 TELA Studio<small></small></header>
<div role="status" aria-live="polite"><h1></h1><p></p></div>
<nav><a hidden target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">打开控制台 ↗</a><button hidden type="button">重新连接</button></nav></article>`
const retry = portal.querySelector('button')
const link = portal.querySelector('a')
portal.querySelector('small').textContent = trusted ? label : 'WebUI'
if (trusted) link.href = buttonUrl
let active = false, busy = false, waiting = false, generation = 0, loggedOut = false, signingOut = false
let timer, attempts = 0, resumeQueued = false
function logoutState() {
  for (const store of ['localStorage','sessionStorage']) {
    try { const state=window[store].getItem(flag); if (state) return state } catch {}
  }
  if (location.hash==='#sf-signed-out') return '1'
  if (location.hash==='#sf-exit-pending') return 'pending'
  return null
}
function signedOut() { return loggedOut || !!logoutState() }
function remember(value,pending=false) {
  loggedOut = value
  const marker=pending?'pending':'1'
  let done=false
  for (const store of ['localStorage','sessionStorage']) {
    try {
      const storage=window[store]
      if (!value || done) storage.removeItem(flag)
      else {
        storage.setItem(flag,marker)
        done=storage.getItem(flag)===marker
      }
    } catch {}
  }
  try {
    if (value && !done) {
      history.replaceState(null,'',pending?'#sf-exit-pending':'#sf-signed-out')
    } else if (location.hash==='#sf-signed-out' || location.hash==='#sf-exit-pending') {
      history.replaceState(null,'',location.pathname+location.search)
    }
  } catch {}
  return logoutState() === (value ? marker : null)
}
function view(state, title, body, action='', consoleLink=false) {
  auth.suifengAuth = 'locked'
  root.inert = true
  root.hidden = true
  if (!portal.isConnected) {
    document.body.append(portal)
    window.dispatchEvent(new Event('suifeng-session-locked'))
  }
  portal.dataset.state = state
  portal.toggleAttribute('data-loading', state==='checking' || state==='retrying')
  portal.querySelector('h1').textContent = title
  portal.querySelector('p').textContent = body
  retry.hidden = !action
  retry.textContent = action
  link.hidden = !consoleLink
}
function showLogout() {
  clearTimeout(timer)
  waiting = false
  if (logoutState()==='pending') {
    view('logout-failed','退出尚未确认','已暂停自动登录。请检查网络后重试退出。','重试退出')
    return
  }
  view('signed-out','已退出网页登录','云端实例仍在运行时会继续计费。需要使用时可以在此重新连接。','重新登录')
}
async function session() {
  const resp = await fetch('/api/auth/status', {
    credentials:'same-origin', mode:'same-origin', cache:'no-store', redirect:'error',
    referrerPolicy:'no-referrer', signal:AbortSignal.timeout(6000)
  })
  if (resp.status!==200 || resp.redirected) throw Error('status')
  const status=await resp.json()
  if (status?.authRequired!==true || typeof status.authenticated!=='boolean') throw Error('contract')
  return status.authenticated
}
async function exclusive(fn) {
  if (navigator.locks?.request) return navigator.locks.request('suifeng.studio.session.v1',fn)
  return fn()
}
function schedule(ms) {
  clearTimeout(timer)
  timer = setTimeout(() => { if (!document.hidden && waiting) void connect() }, ms)
}
async function connect() {
  if (!trusted || busy || signingOut) return
  if (signedOut()) { showLogout(); return }
  busy=true
  waiting=false
  clearTimeout(timer)
  const current=generation
  const stale=()=>current!==generation || signedOut() || signingOut
  view('checking','正在打开工作台','正在验证这台实例的访问权限…')
  try {
    const result=await exclusive(async()=>{
      if (stale()) return
      if (await session()) return {ok:true}
      if (stale()) return
      const adapter=xgc ? await import('/suifeng-xgc.mjs') : await import('/suifeng-chenyu.mjs')
      if (stale()) return
      const reply=await adapter.login()
      if (stale()) return
      if (reply?.ok!==true) return reply
      // An exchange without a working Studio cookie must never start the app.
      if (!await session()) return {ok:false,reason:'cookies'}
      return {ok:true}
    })
    if (stale()) return
    if (result?.ok!==true) {
      if (result?.reason==='verification_required') {
        waiting=true
        view('waiting','首次使用，验证一下身份','请在同一浏览器从'+label+'控制台打开这台实例的 Jupyter，加载后切回本页即可。无需输入验证码。','我已打开，重新连接',true)
        return
      }
      if (result?.reason==='cookies') {
        view('cookies','登录状态未保存','请允许此站点使用 Cookie，再重新连接。','重新连接')
        return
      }
      if (result?.reason==='timeout') {
        waiting=true
        view('timeout','验证超时','请确认本机 Jupyter 已启动，并在同一浏览器从控制台打开它。返回本页会自动重试。','重新连接',true)
        return
      }
      throw Error('transport')
    }
    if (!active) {
      try { await import('/assets/__STUDIO_ENTRY__.js') }
      catch {
        view('assets','工作台文件加载失败','请检查网络后刷新页面，已提交的任务不会重复发送。','刷新页面')
        return
      }
      active=true
    }
    if (stale()) return
    root.hidden=false
    root.inert=false
    portal.remove()
    auth.suifengAuth='verified'
    attempts=0
    window.dispatchEvent(new Event('suifeng-session-ready'))
  } catch {
    if (stale()) return
    if (++attempts<=2) {
      waiting=true
      view('retrying','正在重连工作台','服务可能还在启动，稍后会自动重试。')
      schedule(attempts*1400)
    } else {
      waiting=true
      view('failed','暂时无法连接工作台','请确认实例和 Jupyter 已启动，网络恢复后再试。','重新连接',true)
    }
  } finally {
    busy=false
    if (resumeQueued && waiting && !signedOut()) schedule(150)
    resumeQueued=false
  }
}
async function logout() {
  if (!trusted || signingOut) return
  signingOut=true
  generation++
  remember(true,true)
  clearTimeout(timer)
  waiting=false
  view('checking','正在退出登录','正在关闭此浏览器的工作台会话…')
  try {
    await exclusive(async()=>{
      const response=await fetch('/api/auth/logout',{method:'POST',mode:'same-origin',credentials:'same-origin',
        cache:'no-store',redirect:'error',referrerPolicy:'strict-origin',signal:AbortSignal.timeout(6000)})
      if (response.status!==200 || (await response.json())?.ok!==true || await session()) throw Error()
    })
    const persisted=remember(true)
    showLogout()
    if (active && persisted) location.reload()
  } catch {
    view('logout-failed','未能确认退出','已暂停自动登录。请检查网络后重试退出。','重试退出')
  } finally { signingOut=false }
}
function resume() {
  if (document.hidden || signedOut()) return
  if (busy) { resumeQueued=true; return }
  if (waiting) { attempts=0; schedule(160) }
}
if (!trusted) {
  view('blocked','无法验证此入口','请从云平台控制台在独立标签页中打开本实例的 WebUI。')
} else {
  retry.onclick=()=>{
    if (portal.dataset.state==='logout-failed') { void logout(); return }
    if (portal.dataset.state==='assets') { location.reload(); return }
    if (busy || signingOut) return
    remember(false)
    attempts=0
    void connect()
  }
  window.addEventListener('focus',resume)
  document.addEventListener('visibilitychange',resume)
  window.addEventListener('online',resume)
  window.addEventListener('pageshow',event=>{if(event.persisted) void connect()})
  window.addEventListener('storage',event=>{
    if (event.key!==flag) return
    generation++
    loggedOut=event.newValue!==null
    if (loggedOut) {
      showLogout()
      if (active && event.newValue==='1' && logoutState()==='1') location.reload()
    }
    else if (!document.hidden) void connect()
  })
  window.addEventListener('suifeng-portal-logout',()=>void logout())
  window.addEventListener('tela-auth-required',event=>{
    event.stopImmediatePropagation()
    if (!busy && !waiting && !signingOut && !signedOut()) void connect()
  },true)
  await connect()
}
