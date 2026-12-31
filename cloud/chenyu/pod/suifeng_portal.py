"""Single-purpose authenticated Jupyter Server extension for a ChenYu POD."""
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import stat
import time

from jupyter_server.auth.decorator import allow_unauthenticated
from jupyter_server.base.handlers import JupyterHandler
from jupyter_server.utils import url_path_join

RUNTIME=Path('/dev/shm/suifeng-studio')

def grant(challenge):
    if RUNTIME.is_symlink() or not RUNTIME.is_dir():
        return None
    info=RUNTIME.stat()
    if info.st_uid!=os.getuid() or stat.S_IMODE(info.st_mode)!=0o700:
        return None
    access=RUNTIME/'access'
    if not access.is_file() or access.is_symlink():
        return None
    m=access.stat()
    if m.st_uid!=os.getuid() or stat.S_IMODE(m.st_mode)!=0o600 or m.st_size>2048:
        return None
    code=access.read_text(encoding='utf8').strip().splitlines()[-1]
    if not re.fullmatch(r'[A-Za-z0-9_-]{43}',code):
        return None
    now=int(time.time())
    count=0
    for item in RUNTIME.glob('grant-*'):
        if re.fullmatch('grant-[0-9a-f]{64}',item.name):
            try:
                if item.lstat().st_mtime < now-31:
                    item.unlink()
                else:
                    count+=1
            except FileNotFoundError:
                pass
    if count>=64:
        return None
    proof=secrets.token_hex(32)
    ident=hashlib.sha256((code+':'+proof+':'+challenge).encode('ascii')).hexdigest()
    path=RUNTIME/('grant-'+ident)
    with os.fdopen(os.open(path,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600),'w') as f:
        f.write(str(now+30))
    return proof

class Portal(JupyterHandler):
    def set_cors_headers(self):
        # Never permit an outside page to read the relay as data.
        self.clear_header('Access-Control-Allow-Origin')
        self.clear_header('Access-Control-Allow-Credentials')

    @allow_unauthenticated
    def get(self):
        # No general CORS, no URL credential, no redirect parameter. Only
        # signal "owner required" to a visitor without a valid signed session.
        self.set_header('Cache-Control','private, no-store')
        self.set_header('Referrer-Policy','no-referrer')
        self.set_header('X-Content-Type-Options','nosniff')
        self.set_header('Content-Type','text/html; charset=UTF-8')
        self.set_header('Cross-Origin-Resource-Policy','same-site')
        nonce=secrets.token_urlsafe(20)
        self.set_header('Content-Security-Policy',
            "default-src 'none'; frame-ancestors https://*.chenyu.cn; base-uri 'none'; form-action 'none'; script-src 'nonce-"+nonce+"'")
        proof=None
        provider=self.identity_provider
        if (self.current_user is not None and provider.auth_enabled
                and self.get_cookie(provider.get_cookie_name(self))
                and re.fullmatch('challenge=[0-9a-f]{64}',self.request.query)
                and not self.request.headers.get('Authorization')
                and self.request.headers.get('Sec-Fetch-Dest')=='iframe'
                and self.request.headers.get('Sec-Fetch-Site')=='same-site'):
            try:
                proof=grant(self.request.query[10:])
            except (OSError,ValueError,IndexError):
                pass
        self.finish("""<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><title>随风 Studio</title>
<script nonce=\""""+nonce+"""">
(() => {
    if (window.parent === window || location.protocol !== 'https:' || location.port) return;
    const m = /^([0-9a-f]{32})89(\.[a-z0-9-]{1,63}\.chenyu\.cn)$/.exec(location.hostname);
    if (!m) return;
    window.parent.postMessage({type:'suifeng.portal.v1',proof:"""+json.dumps(proof)+"""},
        'https://' + m[1] + '88' + m[2]);
})();
</script></html>""")

def _jupyter_server_extension_points():
    return [{'module':'suifeng_portal'}]

def _load_jupyter_server_extension(serverapp):
    app=serverapp.web_app
    uri=url_path_join(app.settings['base_url'],'suifeng/portal')
    app.add_handlers('.*$',[(uri,Portal)])
