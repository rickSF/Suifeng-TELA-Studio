"""Portal iframe is not a generic Jupyter client. It may confirm only an existing same-instance challenge."""
import json
import secrets
from pair_core import host,require,Refused
from pair_ipc import approve_portal
from portal_core import FRAME,frame_request

_JS = """
(() => {
  'use strict'
  const parentOrigin = __PARENT__
  const protocol = 'suifeng-portal/1'
  const xsrf = __XSRF__
  if (window.parent === window || window.parent !== window.top) return
  function send(type, challenge) {
    window.parent.postMessage({protocol, type, challenge}, parentOrigin)
  }
  if (!xsrf) return send('identity')
  let sent = false
  async function receive(event) {
    if (sent || event.source !== window.parent || event.origin !== parentOrigin ||
        event.data?.protocol !== protocol || event.data.type !== 'approve') return
    const challenge = event.data.challenge
    if (typeof challenge !== 'string' || !/^[a-f0-9]{64}$/.test(challenge)) return
    sent = true
    window.removeEventListener('message',receive)
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(),6000)
      try {
        const reply = await fetch('/suifeng-pair/v1/portal',{
          method:'POST', mode:'same-origin', redirect:'error', credentials:'same-origin',
          body:JSON.stringify({challenge}), headers:{'Content-Type':'application/json','X-XSRFToken':xsrf},
          cache:'no-store', referrerPolicy:'strict-origin', signal:controller.signal
        })
        if (reply.status === 403 || reply.status === 401) return send('identity')
        if (reply.status===200 && (await reply.json()).ok === true) return send('approved',challenge)
      } finally {clearTimeout(timer)}
    } catch {}
    send('unavailable')
  }
  window.addEventListener('message', receive)
  send('ready')
})()
"""

def render(iid,xsrf):
    import re
    require(xsrf is None or re.fullmatch(r"[a-zA-Z0-9|_-]{8,220}",xsrf))
    peer="https://"+host(iid,80)
    nonce=secrets.token_hex(16)
    base=("default-src 'none'; base-uri 'none'; form-action 'none'; "
          "connect-src 'self'; script-src 'nonce-"+nonce+"'")
    policy=base+"; frame-ancestors "+peer+";"
    js=_JS.replace('__PARENT__',json.dumps(peer)).replace('__XSRF__',json.dumps(xsrf))
    # The platform may drop CSP headers on Jupyter's reverse proxy. Repeat the
    # document-local rules in meta. Parent checks still require both source
    # and origin; frame-ancestors is valid only as an HTTP response header.
    return policy,('<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'
                   +base+'"><meta name="referrer" content="no-referrer"><title>Studio</title>'
                   '<script nonce="'+nonce+'">'+js+'</script>')

def build_handler(Secure,JupyterHandler,server_app,iid):
    from jupyter_server.auth.decorator import allow_unauthenticated
    from tornado import web
    from pair_core import check_id
    check_id(iid)
    class PortalFrame(Secure,JupyterHandler):
        @allow_unauthenticated
        async def get(self):
            # Anonymous frame can only signal "identity" to its exact first-party parent.
            try:
                frame_request(iid,self.request,self.identity_provider.is_token_authenticated(self))
                xsrf=None
                if self.current_user:
                    await self.guard()
                    xsrf=self.xsrf_token.decode("ascii")
                self.secure_headers()
                policy,body=render(iid,xsrf)
                self.clear_header("X-Frame-Options")
                self.set_header("Content-Security-Policy",policy)
                self.set_header("Content-Type","text/html; charset=utf-8")
                self.finish(body)
            except Exception as exc:
                self.fail(exc)

        @web.authenticated
        async def post(self):
            try:
                await self.guard()
                state=frame_request(iid,self.request,self.identity_provider.is_token_authenticated(self))
                try:
                    web.RequestHandler.check_xsrf_cookie(self)
                except web.HTTPError:
                    raise Refused() from None
                await approve_portal(iid,state)
                self.finish({"ok":True})
            except Exception as exc:
                self.fail(exc)
    return FRAME,PortalFrame
