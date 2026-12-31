"""Use only on a reviewed ChenYu POD with dedicated 8188 AND authenticated 8888."""
from pathlib import Path, PurePosixPath
import fcntl, hashlib, json, os, re, secrets, socket, stat, sys, time

BASE=Path(__file__).resolve().parents[1]
WORK=BASE/'work'
RUNTIME=Path('/dev/shm/suifeng-studio')

def check_file(p,want):
    assert p.is_file() and re.fullmatch('[a-f0-9]{64}',want)
    h=hashlib.sha256()
    with p.open('rb') as f:
        for buf in iter(lambda:f.read(8<<20),b''):h.update(buf)
    assert h.hexdigest()==want

def verify():
    assert __debug__ and WORK.resolve()==WORK
    for sub in ('models','models/refmods','outputs','data','projects'):
        p=WORK/sub
        assert p.resolve()==p and p.is_dir() and p.stat().st_uid==os.getuid()
        assert stat.S_IMODE(p.stat().st_mode)==0o700
    for d in ('web','bin'):
        assert (WORK/d).resolve()==BASE/d
    manifest=BASE/'pod/production.sha256'
    assert manifest.resolve()==manifest
    seen=set()
    for line in manifest.read_text(encoding='ascii').splitlines():
        assert re.fullmatch(r'[a-f0-9]{64}  [A-Za-z0-9_./-]+',line)
        name=line[66:]
        p=BASE/name
        assert p.resolve()==p and p.is_relative_to(BASE) and not name.startswith('/') and '..' not in name
        assert name not in seen
        seen.add(name)
        check_file(p,line[:64])
    assert {'bin/tela-studio-web','web/index.html','web/suifeng-launch.mjs','web/suifeng-chenyu.mjs',
            'pod/cloud-models.json','pod/release.json','pod/service.py','pod/suifeng_portal.py',
            'pod/suifeng-portal.json','start-compute.sh'}<=seen
    assert {f.relative_to(BASE).as_posix() for f in (BASE/'web').rglob('*') if f.is_file()}=={n for n in seen if n.startswith('web/')}
    spec=json.loads((BASE/'pod/release.json').read_bytes())
    assert spec['side']=='cy' and spec['nativePortal'] and not spec['eligibleForRelease']
    path=BASE/'pod/cloud-models.json'
    check_file(path,spec['modelSet'])
    rows=json.loads(path.read_bytes())['files']
    assert len({r['path'] for r in rows})==len(rows)==27
    for r in rows:
        p=WORK/'models'/r['path']
        assert p.parent.resolve()==p.parent and p.is_relative_to(WORK/'models')
        assert not PurePosixPath(r['path']).is_absolute() and '..' not in PurePosixPath(r['path']).parts
        assert p.is_file() and p.stat().st_size==r['size']
        check_file(p,r['sha256'])

def launch():
    assert __debug__ and sys.argv[1:]==['--paired-pod']
    os.umask(0o077)
    RUNTIME.mkdir(mode=0o700,exist_ok=True)
    m=RUNTIME.lstat()
    assert RUNTIME.resolve()==RUNTIME and stat.S_ISDIR(m.st_mode) and m.st_uid==os.getuid() and stat.S_IMODE(m.st_mode)==0o700
    fd=os.open(RUNTIME/'service.lock',os.O_NOFOLLOW|os.O_CREAT|os.O_RDWR,0o600)
    fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
    os.set_inheritable(fd,True)
    verify()
    with socket.socket() as s:s.bind(('0.0.0.0',8188))
    with socket.create_connection(('127.0.0.1',8888),timeout=3):pass
    pw=secrets.token_urlsafe(32)
    access=RUNTIME/('new-'+secrets.token_hex(12))
    with access.open('x',encoding='utf-8') as f:f.write('请先阅读本实例的模型与软件许可。请勿分享登录材料。\n'+pw+'\n')
    access.replace(RUNTIME/'access')
    env={k:v for k,v in os.environ.items() if k in ('PATH','HOME','LD_LIBRARY_PATH','LANG','LC_ALL','CUDA_VISIBLE_DEVICES','NVIDIA_VISIBLE_DEVICES','CUDA_HOME')}
    env.update(SUIFENG_PORTAL_DIR=str(RUNTIME),TELA_WEB_PASSWORD=pw,TELA_STUDIO_ROOT=str(WORK),
               TELA_WEB_LISTEN='0.0.0.0:8188',TELA_MODELS=str(WORK/'models'))
    os.chdir(WORK)
    os.execve(BASE/'start-compute.sh',['start-compute.sh'],env)

if __name__=='__main__':launch()
