"""Single-user private process only. A reboot requires a new private launch."""
import os,stat,fcntl,secrets
from pathlib import Path
app=Path('/root/suifeng-v1.0.5')
work=app/'work'
tmp=Path('/dev/shm/suifeng-v1.0.5')
assert __debug__ and app.resolve()==app and work.resolve()==work==Path.cwd()
assert (work/'bin').resolve()==app/'bin' and (work/'web').resolve()==app/'web'
assert (work/'models').resolve()==work/'models' and (work/'models/refmods').resolve()==work/'models/refmods'
assert tmp.parent.resolve()==tmp.parent and not os.path.lexists(tmp)
os.umask(0o077)
tmp.mkdir(mode=0o700)
h=os.open(tmp/'service.lock',os.O_CREAT|os.O_EXCL|os.O_RDWR|os.O_NOFOLLOW,0o600)
fcntl.flock(h,fcntl.LOCK_EX|fcntl.LOCK_NB)
os.set_inheritable(h,True)
pwd=secrets.token_urlsafe(32)
p=tmp/'access'
with p.open('x',encoding='utf8') as fp:fp.write('本机 v1.0.5 私测，仅限本人授权的创作，使用前请阅读 pod/licenses 全部许可。\n'+pwd+'\n')
assert stat.S_IMODE(p.stat().st_mode)==0o600
env={k:v for k,v in os.environ.items() if k in ('PATH','HOME','LD_LIBRARY_PATH','LANG','LC_ALL','CUDA_VISIBLE_DEVICES','NVIDIA_VISIBLE_DEVICES','CUDA_HOME')}
env.update(SUIFENG_PORTAL_DIR=str(tmp),TELA_WEB_PASSWORD=pwd,TELA_STUDIO_ROOT=str(work),
           TELA_WEB_LISTEN='127.0.0.1:18192',TELA_MODELS=str(work/'models'))
os.execve(app/'start-compute.sh',['start-compute.sh'],env)
