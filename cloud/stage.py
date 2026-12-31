"""Stage the cloud-only WebUI on the versioned Studio engine. No deployment operations."""
from pathlib import Path
import hashlib, subprocess, re, sys, json
assert __debug__
cloud=Path(__file__).resolve().parent
root=Path(sys.argv[1]).resolve()
source=root/'studio'
target=sys.argv[2]
provider={'xgc':'xgc','cy':'chenyu'}[target]
version=json.loads((cloud.parent/'package.json').read_text('utf8'))['version']
assert subprocess.check_output(['node','scripts/studio-version.mjs','check'],cwd=cloud.parent,text=True).strip()=='v'+version
assert subprocess.check_output(['git','rev-parse','HEAD'],cwd=cloud.parent)==subprocess.check_output(['git','rev-parse','HEAD'],cwd=source)
assert (source/'package.json').read_text('utf8')==(cloud.parent/'package.json').read_text('utf8')
adapter=cloud/provider/'web'/('suifeng-'+provider+'.mjs')
entry,=re.findall(r'<script type="module"[^>]*src="(/assets/index-[^"]+\.js)"',(source/'dist/index.html').read_text('utf8'))
launch=(cloud/'web/suifeng-launch.mjs').read_bytes().replace(b'/assets/__STUDIO_ENTRY__.js',entry.encode())
wrapper=root/'suifeng-launch.mjs'
if wrapper.exists(): assert wrapper.read_bytes()==launch
else: wrapper.write_bytes(launch)
sha=lambda b:hashlib.sha256(b).hexdigest()
files={'suifeng-launch.mjs':wrapper.read_bytes(),'suifeng-'+provider+'.mjs':adapter.read_bytes()}
assert b"'strict-origin'" in adapter.read_bytes()
for p in [wrapper,adapter]: subprocess.run(['node','--input-type=module','--check'],input=p.read_bytes(),check=True)
base=source/'dist'
for path in base.rglob('*'):
    if not path.is_file():continue
    name=path.relative_to(base).as_posix()
    assert re.fullmatch(r'(assets/[-.a-zA-Z0-9_]+\.(css|js)|index\.html)',name)
    files[name]=path.read_bytes()
entry,=re.findall(r'<script type="module"[^>]*src="(/assets/index-[^"]+\.js)"',files['index.html'].decode())
assert wrapper.read_text('utf-8').count(entry)==1
assert entry[1:] in files
app,=[v for k,v in files.items() if k.startswith("assets/App-") and k.endswith('.js')]
for s in ['音频创作','LLM 推理','音色设计','Breeze TTS 2','退出网页登录','加入队列','脸部修复','RefMod','suifeng-session-ready','suifeng-session-locked', '输出语言', '中译英固定英文',version]:
    assert s.encode() in app,s
for s in ['前往 Jupyter 领取','粘贴一次性网页码','解锁进入','/suifeng-pair/v1/web']:
    assert all(s.encode() not in v for v in files.values())
files['index.html']=files['index.html'].replace(entry.encode(),b'/suifeng-launch.mjs').replace(b'<head>', b'<head>\n    <meta name="referrer" content="strict-origin"><meta name="suifeng-portal" content="__VERSION__">').replace(b'__VERSION__',version.encode()).replace(b'<div id="root"></div>', '<div id="root"><p style="margin:12vh auto;text-align:center;font:16px system-ui">正在载入随风 TELA Studio…</p></div>'.encode())
assert len(files['index.html']) < 2048
manifest=''.join(f'{sha(files[f])}  {f}\n' for f in sorted(files)).encode()
out=root/target
def write(p,b):
    p.parent.mkdir(exist_ok=True,parents=True)
    if p.exists(): assert p.read_bytes()==b and not p.is_symlink(),p
    else:
        with p.open('xb') as f: f.write(b)
for name,blob in files.items():write(out/'web'/name,blob)
assert set(files)=={p.relative_to(out/'web').as_posix() for p in (out/'web').rglob('*') if p.is_file()}
write(out/'web.sha256',manifest)
record={'version':version,'server':'v'+version,'provider':provider,'files':len(files),'entry':entry,'manifest':sha(manifest),'adapter':sha(adapter.read_bytes()),'launch':sha(wrapper.read_bytes()),'index':sha(files['index.html']),'commonApp':sha(app)}
write(out/'web.json',(json.dumps(record,indent=2)+'\n').encode())
print(json.dumps(record))
