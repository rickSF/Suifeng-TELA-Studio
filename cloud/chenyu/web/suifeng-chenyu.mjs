// Only the verified 8188 / 8888 service pair. No API key, Jupyter credential,
// user-supplied peer URL, account lookup, credential storage or task replay.
const studio = /^([0-9a-f]{32})88(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.chenyu\.cn)$/
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const failure = reason => ({ok:false, reason})
const unavailable = () => failure('unavailable')
let active

async function request(path, signal, proof) {
  if (signal.aborted) throw Error()
  const options = {
    signal, method:'GET', mode:'same-origin', credentials:'same-origin',
    redirect:'error', cache:'no-store', referrerPolicy:'no-referrer',
  }
  if (proof !== undefined) {
    options.method = 'POST'
    options.referrerPolicy = 'strict-origin'
    options.headers = {'Content-Type':'application/json', 'X-Suifeng-Origin': location.origin}
    options.body = JSON.stringify({proof})
  }
  const response = await fetch('/api/auth/' + path, options)
  if (!response.ok || response.redirected || signal.aborted) throw Error()
  return await response.json()
}

async function authorized(signal) {
  const status = await request('status', signal)
  if (status?.authRequired !== true || typeof status.authenticated !== 'boolean') throw Error()
  return status.authenticated
}

function exchange(peer, challenge, signal) {
  if (!digest(challenge) || signal.aborted) throw Error()
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe')
    frame.hidden = true
    frame.title = '晨羽实例身份验证'
    frame.referrerPolicy = 'no-referrer'
    function finish(value) {
      window.removeEventListener('message', receive)
      signal.removeEventListener('abort', stop)
      frame.onerror = null
      frame.remove()
      if (value === undefined) reject(Error())
      else resolve(value)
    }
    function stop() { finish(undefined) }
    function receive(event) {
      if (!frame.contentWindow || event.origin !== peer || event.source !== frame.contentWindow) return
      const data = event.data
      if (data?.type !== 'suifeng.portal.v1') return
      if (data.proof === null || digest(data.proof)) finish(data.proof)
      else stop()
    }
    try {
      frame.onerror = stop
      signal.addEventListener('abort', stop, {once:true})
      window.addEventListener('message', receive)
      frame.src = peer + '/suifeng/portal?challenge=' + challenge
      document.body.append(frame)
    } catch { stop() }
  })
}

async function attempt(peer, signal) {
  if (await authorized(signal)) return {ok:true}
  const challenge = await request('portal', signal)
  const proof = await exchange(peer, challenge?.challenge, signal)
  if (proof === null) return failure('verification_required')
  // The exchange is single-use. After any transport error, the next independent
  // login checks session status before requesting a new challenge.
  const result = await request('portal', signal, proof)
  if (result?.ok !== true) return unavailable()
  if (!(await authorized(signal))) return failure('cookies')
  return {ok:true}
}

async function connect() {
  const match = studio.exec(location.hostname)
  if (!match || location.protocol !== 'https:' || location.port || window.top !== window.self ||
      location.origin !== 'https://' + match[0]) return unavailable()
  const peer = 'https://' + match[1] + '89' + match[2]
  const controller = new AbortController()
  let close
  const closed = new Promise(resolve => { close = resolve })
  const cancel = () => { close(unavailable()); controller.abort() }
  const timer = setTimeout(() => { close(failure('timeout')); controller.abort() }, 12000)
  try {
    window.addEventListener('pagehide', cancel, {once:true})
    return await Promise.race([closed, attempt(peer, controller.signal)])
  } catch {
    return unavailable()
  } finally {
    clearTimeout(timer)
    window.removeEventListener('pagehide', cancel)
    controller.abort()
  }
}

export async function login() {
  if (!active) active = connect().catch(unavailable).finally(() => { active = undefined })
  return active
}
