const protocol = 'suifeng-portal/1'
let pending

function enter() {
  const failure = reason => ({ ok: false, reason })
  const unavailable = failure('unavailable')
  const host = /^https:\/\/([a-z0-9]{16})-80\.container\.x-gpu\.com$/.exec(location.origin)
  if (!host || window.self !== window.top || !document.body) return Promise.resolve(unavailable)
  const peer = 'https://' + host[1] + '-8888.container.x-gpu.com'
  const frame = document.createElement('iframe')
  const abort = new AbortController()
  frame.hidden = true
  frame.tabIndex = -1
  frame.setAttribute('aria-hidden', 'true')
  frame.referrerPolicy = 'no-referrer'
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin')
  frame.src = peer + '/suifeng-pair/v1/portal'
  return new Promise(resolve => {
    let phase = 'ready'
    let challenge
    const timer = setTimeout(() => finish(failure('timeout')), 12000)
    function finish(value) {
      if (phase === 'done') return
      phase = 'done'
      clearTimeout(timer)
      window.removeEventListener('message', receive)
      window.removeEventListener('pagehide', stop)
      abort.abort()
      frame.remove()
      challenge = undefined
      resolve(value)
    }
    function stop() { finish(unavailable) }
    async function exchange(body) {
      const reply = await fetch('/api/auth/portal', {
        method: 'POST', body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin', mode: 'same-origin', redirect: 'error',
        cache: 'no-store', referrerPolicy: 'strict-origin', signal: abort.signal
      })
      if (reply.status !== 200 || !/^application\/json\b/i.test(reply.headers.get('content-type') || '')) throw new Error('portal')
      return reply.json()
    }
    async function receive(event) {
      if (phase === 'done' || event.origin !== peer || !frame.contentWindow ||
          event.source !== frame.contentWindow || event.data?.protocol !== protocol) return
      const msg = event.data
      try {
        if (msg.type === 'identity') return finish(failure('verification_required'))
        if (msg.type === 'unavailable') return stop()
        if (phase === 'ready' && msg.type === 'ready') {
          phase = 'begin'
          const value = await exchange({ action: 'begin' })
          if (phase !== 'begin') return
          if (value?.expiresIn !== 30 || typeof value.challenge !== 'string' || !/^[a-f0-9]{64}$/.test(value.challenge)) return stop()
          challenge = value.challenge
          phase = 'confirm'
          frame.contentWindow.postMessage({ protocol, type: 'approve', challenge }, peer)
        } else if (phase === 'confirm' && msg.type === 'approved' && msg.challenge === challenge) {
          phase = 'consume'
          const result = await exchange({ action: 'complete', challenge })
          if (phase === 'consume') finish(result?.ok === true ? { ok: true } : unavailable)
        }
      } catch { stop() }
    }
    try {
      window.addEventListener('message', receive)
      window.addEventListener('pagehide', stop)
      frame.onerror = stop
      document.body.appendChild(frame)
    } catch { stop() }
  })
}

export async function login() {
  if (!pending) {
    pending = Promise.resolve().then(enter).catch(() => ({ ok: false, reason: 'unavailable' }))
      .finally(() => { pending = undefined })
  }
  return pending
}
