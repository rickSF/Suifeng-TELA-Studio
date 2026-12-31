"""Start a per-instance Studio behind a local gateway. Keep platform auth in Jupyter."""
from pathlib import Path
import os,stat,sys,time,re,secrets,hashlib,json,http.client,fcntl,socket,subprocess,resource
BASE=Path('/root/suifeng-v12-5ef260a')
MEM=Path('/dev/shm/suifeng-studio')
def require(v):
    if not v:raise RuntimeError('studio unavailable')
def private(p):
    s=p.lstat()
    return stat.S_ISDIR(s.st_mode) and s.st_uid==0 and (s.st_mode&0o077)==0
def materialize_programs():
    # Only these two known ELF files can lose +x to a provider read-only link.
    for real, expected in (
      (Path('/root/tela-engine/bin/tela'),'ea97b0d334324cc40736fea950280037ab71011b82a37b20d55f984dcbd3e707'),
      (Path('/root/tela-deps/audio/audiocpp_server'),'6b1fdb52e5f7efcf0f5fec30c32c21f9b275f489e4029535b308ca3259db500e'),
    ):
        require(real.parent.resolve()==real.parent and real.is_file())
        # Provider controls "/" permissions. The private 0700 boundary is /root.
        # Package extraction may retain the build UID on the inner bin directory.
        require(is_private_program_root(real))
        def verify(f):
            h=hashlib.sha256()
            with f.open('rb') as s:
                block=s.read(4)
                require(block==b'\x7fELF')
                h.update(block)
                for block in iter(lambda:s.read(4*1024**2),b''):h.update(block)
            require(h.hexdigest()==expected)
        verify(real)
        if real.is_symlink():
            original=real.readlink()
            require(real.resolve().is_relative_to('/.xgcos/.links') and any(row.split()[1]=='/.xgcos/.links' and 'ro' in row.split()[3].split(',') for row in Path('/proc/mounts').read_text().splitlines()))
            if not os.access(real,os.X_OK):
                tmp=real.parent/('.verified-'+secrets.token_hex(12))
                with tmp.open('xb') as out,real.open('rb') as src:
                    for block in iter(lambda:src.read(4*1024**2),b''):out.write(block)
                    out.flush()
                    os.fsync(out.fileno())
                tmp.chmod(0o700)
                verify(tmp)
                require(real.is_symlink() and real.readlink()==original)
                os.replace(tmp,real)
        else:
            require(real.stat().st_uid==0 and not (real.stat().st_mode&0o022))
        require(os.access(real,os.X_OK))
def is_private_program_root(real):
    root=Path('/root')
    package=real.parent.parent
    return (package.parent==root and root.resolve()==root and private(root)
            and package.stat().st_uid==0 and not (package.stat().st_mode&0o022)
            and real.parent.resolve()==real.parent and not (real.parent.stat().st_mode&0o022))

def validate():
    for folder in [BASE,BASE/'studio',BASE/'pair',BASE/'runtime-home']:
        require(private(folder))
    for line in (BASE/'SHA256SUMS').read_text(encoding='ascii').splitlines():
        digest,name=line.split('  ')
        p=BASE/name
        require(p.is_relative_to(BASE) and '..' not in p.parts and p.parent.resolve()==p.parent and p.is_file())
        if p.is_symlink():
            # XGC replaces large binaries with content-addressed read-only mount links.
            require(p.resolve().is_relative_to('/.xgcos/.links') and any(row.split()[1]=='/.xgcos/.links' and 'ro' in row.split()[3].split(',') for row in Path('/proc/mounts').read_text().splitlines()))
        else:require(p.stat().st_uid==0)
        require(hashlib.sha256(p.read_bytes()).hexdigest()==digest)
    import runpy
    runpy.run_path(str(BASE/'model_gate.py'))['gate']()
    require((BASE/'studio/runtime/tela').resolve()==Path('/root/tela-engine') and os.access(BASE/'studio/runtime/tela/bin/tela',os.X_OK))
def check(iid,port,path,method='GET'):
    conn=http.client.HTTPConnection('127.0.0.1',port,timeout=2)
    try:
        conn.request(method,path,headers={'Host':iid+'-'+('8888' if port==8888 else '80')+'.container.x-gpu.com','Connection':'close','Accept':'application/json'})
        r=conn.getresponse()
        return r.status,r.headers.get_all('X-Suifeng-Pair'),r.read(2048)
    finally:conn.close()
def healthy(iid):
    try:
        return (check(iid,8888,'/api/me')[0] in (401,403) and check(iid,8888,'/suifeng-pair/v1/web')[0] in (302,401,403)
         and check(iid,8888,'/suifeng-pair/v1/code','POST')[0] in (401,403)
         and check(iid,8188,'/api/health')[0]==401 and
         json.loads(check(iid,8188,'/api/compute/info')[2])==dict(protocol='suifeng-studio/1',authRequired=True,authenticated=False)
         and (MEM/'issue.sock').is_socket() and stat.S_IMODE((MEM/'issue.sock').lstat().st_mode)==0o600)
    except Exception:return False
def nginx(*args):
    result=subprocess.run(['/usr/sbin/nginx',*args],stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,timeout=8)
    return result.returncode==0 and b'conflicting server name' not in result.stderr
def run():
    os.umask(0o077)
    resource.setrlimit(resource.RLIMIT_CORE,(0,0))
    iid=os.environ.get('XGC_INSTANCE_ID','')
    require(re.fullmatch('[a-z0-9]{16}',iid) and os.getuid()==0)
    require(any(l.split()[1:3]==['/dev/shm','tmpfs'] for l in Path('/proc/mounts').read_text().splitlines()))
    os.environ.clear()
    os.environ.update(PATH='/usr/sbin:/usr/bin:/sbin:/bin',LANG='C.UTF-8')
    MEM.mkdir(mode=0o700,exist_ok=True)
    require(private(MEM))
    lock=(MEM/'gateway.lock').open('a')
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    materialize_programs()
    validate()
    for port in [8188,18189]:
        with socket.socket() as probe:probe.bind(('127.0.0.1',port))
    ipc=MEM/'issue.sock'
    if ipc.is_socket():
        with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as probe:
            probe.settimeout(1)
            try:probe.connect(str(ipc));return
            except ConnectionRefusedError:ipc.unlink()
    sys.path.insert(0,str(BASE/'pair'))
    from render_gateway import render
    body=render(iid)
    live=MEM/'active.conf'
    if live.exists():live.unlink()
    require(nginx('-t'))
    pid=Path('/run/nginx.pid')
    active=False
    if pid.is_file() and pid.read_text().strip().isdigit():
        comm=Path('/proc')/pid.read_text().strip()/'comm'
        active=comm.is_file() and comm.read_text().strip()=='nginx'
    if not active:require(nginx())
    env=dict(HOME=str(BASE/'runtime-home'),USER='root',PATH='/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',LANG='C.UTF-8',SUIFENG_PAIR_V1='verified-single-user',XGC_INSTANCE_ID=iid,LD_LIBRARY_PATH=':'.join(x for x in ['/root/tela-engine/lib','/usr/local/nvidia/lib64','/usr/local/nvidia/lib','/usr/local/cuda/lib64','/usr/lib/x86_64-linux-gnu'] if Path(x).is_dir()))
    child=subprocess.Popen(['/root/miniconda3/bin/python','-E','-s','-B',str(BASE/'pair/pair_gateway.py')],env=env,cwd=BASE/'pair',stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,close_fds=True)
    try:
        (MEM/'gateway.pid').write_text(str(child.pid))
        for i in range(120):
            require(child.poll() is None)
            if healthy(iid):break
            time.sleep(1)
        else:raise RuntimeError('service unavailable')
        stage=MEM/('staging-'+secrets.token_hex(8))
        with stage.open('x') as f:f.write(body)
        os.replace(stage,live)
        require(nginx('-t') and nginx('-s','reload'))
        for i in range(25):
            time.sleep(.2)
            if check(iid,80,'/api/compute/info')[:2]==(200,['1']) and check(iid,80,'/api/health')[0]==401:break
        else:raise RuntimeError('gateway unavailable')
        child.wait()
    finally:
        if live.exists():live.unlink()
        if nginx('-t'):nginx('-s','reload')
        if child.poll() is None:child.terminate()
if __name__=='__main__':run()
