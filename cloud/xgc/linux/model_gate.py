"""Only file-level links to verified weights. RefMod writes stay in this installation."""
import os,sys,hashlib,json,stat
from pathlib import Path as P
BASE=P('/root/suifeng-v12-5ef260a')
POOL=P('/root/.tela/models')
OVER=BASE/'weights'
ROOT=BASE/'studio/models'
PLAN='4fb34f180ccdfbf4f3ab5d59c94fc7eaaebe900f0753b38c6738c174681b1134'
def req(v):
    if not v:raise RuntimeError("model root check failed")
def private(p):
    st=p.lstat()
    req(p.resolve()==p and stat.S_ISDIR(st.st_mode) and st.st_uid==0 and st.st_mode&0o077==0 and not os.path.ismount(p))
    req(not any(row.split()[4]==str(p) for row in P('/proc/self/mountinfo').read_text().splitlines()))
def plan():
    d=(BASE/'cloud-models.json').read_bytes()
    req(hashlib.sha256(d).hexdigest()==PLAN)
    out=json.loads(d)['files']
    req(len(out)==27 and sum(v['size'] for v in out)==175112391382)
    return out
def src(item):
    rel=item['path']
    for base in (OVER,POOL):
        p=base/rel
        if not os.path.lexists(p):continue
        req(p.parent.resolve()==p.parent and p.is_file())
        if p.is_symlink():
            req(p.resolve().is_relative_to('/.xgcos/.links') and any(l.split()[1]=='/.xgcos/.links' and 'ro' in l.split()[3].split(',') for l in P('/proc/mounts').read_text().splitlines()))
        else:req(p.stat().st_uid==0 and p.resolve()==p)
        if p.stat().st_size!=item['size']:continue
        if rel.endswith('.gguf'):
            with p.open('rb') as f:req(f.read(4)==b'GGUF')
        return p
    return None
def gate(stage=False):
    private(BASE)
    private(BASE/'studio')
    for p in (ROOT,ROOT/'refmods',OVER):private(p)
    if stage:req(not list((ROOT/'refmods').iterdir()))
    missing=[]
    for item in plan():
        p=src(item)
        if not p:
            missing.append(item['path'])
            continue
        end=ROOT/item['path']
        d=ROOT
        for name in end.relative_to(ROOT).parts[:-1]:
            d=d/name
            if stage and not os.path.lexists(d):d.mkdir(mode=0o700)
            private(d)
        if stage and not os.path.lexists(end):end.symlink_to(p)
        req(end.is_symlink() and end.readlink()==p and end.resolve()==p.resolve())
    if not stage:
        req(not missing)
        receipt=BASE/'verified-models.json'
        req(receipt.resolve()==receipt and receipt.stat().st_uid==0)
        v=json.loads(receipt.read_text())
        req(v['ok'] and v['manifestSha256']==PLAN and v['mode']=='full_sha256' and v['matched']==v['linkCount']==27 and not v['extraWeights'] and not v['gaps'])
    return missing
if __name__=='__main__':print(json.dumps(dict(missing=gate('--stage' in sys.argv))))
