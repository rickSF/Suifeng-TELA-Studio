"""Update only a verified private fork. No listeners, images or billing actions created."""
from pathlib import Path
import hashlib, os, re, secrets, subprocess, argparse, http.client

ROOT = Path('/root/suifeng-v12-5ef260a')
UI = Path(__file__).resolve().parent
CONF = 'pair/studio-nginx.conf.in'
LIVE = Path('/dev/shm/suifeng-studio/active.conf')
BACKUP = UI / 'gateway.original'
NGINX = '/usr/sbin/nginx'
HOME = '''    location = / {
        proxy_set_header Host @@HOST@@;
        proxy_set_header Authorization "";
        proxy_set_header Proxy-Authorization "";
        proxy_set_header Connection close;
        proxy_set_header Accept-Encoding "";
        proxy_hide_header X-Suifeng-Pair;
        proxy_hide_header Access-Control-Allow-Origin;
        proxy_hide_header Access-Control-Allow-Credentials;
        proxy_next_upstream off;
        proxy_pass http://127.0.0.1:8188;
        sub_filter_once on;
        sub_filter '</body>' '$magi_entry</body>';
    }
'''
ENTRY = '''map $cookie_tela_session $magi_entry {
    default "";
    ~^[a-zA-Z0-9]+$ '<a href="/magi2/" target="_blank" rel="noopener" style="position:fixed;right:18px;bottom:18px;z-index:1000;background:#143831;color:#a8f9dc;padding:8px 14px;border:1px solid #388b76;border-radius:18px;text-decoration:none;font:600 13px system-ui">MAGI 2 ↗</a>';
}
'''
def require(condition,message):
    if not condition:
        raise RuntimeError(message)

def patch(raw):
    anchor = '    location / {'
    require(raw.count(anchor)==1 and 'magi2/' not in raw and '127.0.0.1:8188;' in raw
            and 'server_name @@HOST@@;' in raw and 'location = /api/auth/login' in raw,
            'Unrecognized V12 template')
    return ENTRY+raw.replace(anchor,(UI/'gateway.inc').read_text()+HOME+anchor)

def digest(data):
    return hashlib.sha256(data).hexdigest()

def updated_manifest(current, old, new):
    before=digest(old)+'  '+CONF
    rows=current.decode('ascii').splitlines()
    require(rows.count(before)==1,'Unrecognized or unverified gateway manifest')
    return current.replace(before.encode(),(digest(new)+'  '+CONF).encode())

def write(path,data):
    require(not path.is_symlink() and path.parent.resolve()==path.parent,'Unexpected symlink')
    tmp = path.with_name('.magi-stage-'+secrets.token_hex(10))
    with tmp.open('xb') as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp,path)

def render(template,name):
    return template.decode().replace('@@HOST@@',name).replace('@@ORIGIN_RE@@',name.replace('.','[.]')).encode()

def reload():
    subprocess.run([NGINX,'-t'],timeout=10,check=True)
    subprocess.run([NGINX,'-s','reload'],timeout=10,check=True)

def install(live,undo):
    os.umask(0o077)
    require(os.getuid()==0 and UI==Path('/root/magi-v12/ui'),'Private fork only')
    conf=ROOT/CONF
    manifest=ROOT/'SHA256SUMS'
    old=conf.read_bytes()
    if undo:
        original=BACKUP.read_bytes()
        require(old==patch(original.decode()).encode(),'Unexpected private gateway modifications')
        new=original
    else:
        if BACKUP.exists():
            require(BACKUP.read_bytes()==old,'Gateway already installed or an old backup exists')
        new=patch(old.decode()).encode()
    previous=manifest.read_bytes()
    fresh=updated_manifest(previous,old,new)
    pending=[(conf,old,new),(manifest,previous,fresh)]
    if live:
        current=LIVE.read_bytes()
        ids=re.findall(r'^\s*server_name ([a-z0-9]{16}-80\.container\.x-gpu\.com);',current.decode(),re.M)
        require(len(ids)==1 and render(old,ids[0])==current,'Active config differs from template')
        if not undo:
            conn=http.client.HTTPConnection('127.0.0.1',18190,timeout=4)
            try:
                conn.request('GET','/magi2/status',headers={'Host':ids[0]})
                require(conn.getresponse().status==401,'Expected anonymous rejection on port 18190')
            finally:
                conn.close()
        pending.append((LIVE,current,render(new,ids[0])))
    if not undo and not BACKUP.exists():
        write(BACKUP,old)
    done=[]
    try:
        for path,src,dst in pending:
            require(path.read_bytes()==src,'Unexpected change during install')
            write(path,dst)
            done.append((path,src))
        if live:
            reload()
    except BaseException:
        for path,src in reversed(done):
            write(path,src)
        if live and len(done)==3:
            reload()
        raise
    print('gateway restored' if undo else 'gateway installed',digest(new))

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--live',action='store_true')
    p.add_argument('--undo',action='store_true')
    args=p.parse_args()
    install(args.live,args.undo)
