from pathlib import Path as P
import os,sys,shutil,subprocess as sp,hashlib,time,http.client,re,fcntl
import install as gateway
os.umask(0o077)
base=P('/root/magi-v12')
stage=base/'v131'
assert P.cwd()==stage and stage.resolve()==stage
conf=gateway.ROOT/gateway.CONF
manifest=gateway.ROOT/'SHA256SUMS'
live=gateway.LIVE
startup=P('/scripts/start.d/magi-ui.sh')
backup=stage/'before'
lock=open('/dev/shm/magi-render.lock','a')
fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
assert int(sp.check_output(['nvidia-smi','--query-gpu=memory.used','--format=csv,noheader,nounits']).strip())<1600
assert not list((base/'jobs').glob('*/input.txt'))
old=conf.read_bytes()
current=live.read_bytes()
assert old.count(b'client_max_body_size 16k;')==1 and old.count(b'127.0.0.1:18190')==2
new=old.replace(b'client_max_body_size 16k;',b'client_max_body_size 45m;').replace(b'127.0.0.1:18190',b'127.0.0.1:18191')
names=re.findall(r'^\s*server_name ([a-z0-9]{16}-80\.container\.x-gpu\.com);',current.decode(),re.M)
assert len(names)==1 and gateway.render(old,names[0])==current
assert startup.read_bytes()==(base/'ui/magi-boot.sh').read_bytes()
assert (stage/'bin/tela').is_file() and (stage/'models/tokenizer.json').is_file()
digest=hashlib.sha256((stage/'bin/tela').read_bytes()).hexdigest()
boot=startup.read_text().replace('magi-ui-start.lock','magi131-start.lock').replace('/usr/bin/python3 -I -B /root/magi-v12/ui/verify_cli.py',f'echo "{digest}  /root/magi-v12/v131/bin/tela" | sha256sum -c -').replace('ui/server.py','v131/server131.py')
assert 'v131/server131.py' in boot
sp.run(['bash','-n','render131.sh'],check=True)
assert not (base/'render132.sh').exists()
pairs=[(conf,new),(manifest,gateway.updated_manifest(manifest.read_bytes(),old,new)),(startup,boot.encode()),(live,gateway.render(new,names[0]))]
backup.mkdir()
for p,_ in pairs:shutil.copy2(p,backup/p.name)
for p in [base/'ui/server.py',base/'render.sh',base/'ui/gateway.inc']:shutil.copy2(p,backup/p.name)
def update(p,data):
    gateway.write(p,data)
    if p==startup:p.chmod(0o700)
try:
    shutil.copyfile(stage/'render131.sh',base/'render132.sh')
    (base/'render132.sh').chmod(0o700)
    P('/dev/shm/magi131-legacy').touch()
    (stage/'boot.sh').write_text(boot)
    sp.run(['sh','boot.sh'],check=True)
    time.sleep(2)
    c=http.client.HTTPConnection('127.0.0.1',18191,timeout=5)
    c.request('GET','/magi2/status',headers={'Host':names[0]})
    assert c.getresponse().status==401
    c.close()
    assert not list((base/'jobs').glob('*/input.txt'))
    for p,data in pairs:
        assert p.read_bytes()==(backup/p.name).read_bytes()
        update(p,data)
    gateway.reload()
    print('verified',digest)
except BaseException:
    for p,_ in pairs:update(p,(backup/p.name).read_bytes())
    gateway.reload()
    raise
