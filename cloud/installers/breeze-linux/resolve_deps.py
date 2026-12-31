"""Capture PyPI metadata only, for the reviewed, private Breeze inference environment."""
import concurrent.futures as cf
import json, re, urllib.request
from pathlib import Path
from importlib import metadata as local
from packaging.requirements import Requirement
from packaging.utils import canonicalize_name as canonical,parse_wheel_filename
from packaging.specifiers import SpecifierSet
from packaging.tags import cpython_tags, compatible_tags
from packaging.markers import default_environment
from urllib.parse import urlparse

BASE=Path(__file__).resolve().parent
META=BASE/'metadata'
META.mkdir(exist_ok=True)
REQ=['torch==2.9.1','torchaudio==2.9.1','qwen-tts==0.1.1','transformers==4.57.3','accelerate==1.12.0',
     'pip==25.3','setuptools==80.9.0','wheel==0.45.1','numpy','soundfile','sentencepiece','protobuf==5.29.5']
BASE_PIN={'audioread':'3.1.0','onnxruntime':'1.23.2','packaging':'25.0','filelock':'3.20.0','typing-extensions':'4.15.0',
          'setuptools':'80.9.0','pip':'25.3','wheel':'0.45.1','requests':'2.32.5',
          'numpy':'2.2.6','scipy':'1.15.3','librosa':'0.11.0','numba':'0.63.1','llvmlite':'0.46.0',
          'networkx':'3.4.2','scikit-learn':'1.7.2','fsspec':'2025.10.0','decorator':'5.2.1',
          'regex':'2025.11.3','tqdm':'4.67.1','psutil':'7.1.3','pooch':'1.8.2','soundfile':'0.13.1',
          'tokenizers':'0.22.2','huggingface-hub':'0.36.2','safetensors':'0.6.2','pillow':'11.3.0',
          'coloredlogs':'15.0.1','humanfriendly':'10.0','sox':'1.5.0','joblib':'1.5.2','aiohttp':'3.13.2',
          'einops':'0.8.1','flatbuffers':'25.9.23','urllib3':'2.6.3','threadpoolctl':'3.6.0',
          'idna':'3.11','platformdirs':'4.5.0','sentencepiece':'0.2.1','protobuf':'5.29.5',
          'charset-normalizer':'3.4.4','certifi':'2025.11.12','hf-xet':'1.2.0','pycparser':'2.23'}
def retrieve(item):
    name,ver=item
    assert re.fullmatch('[a-z0-9-]+',name) and re.fullmatch('[0-9.a-z]+',ver)
    dest=META/(name+'-'+ver+'.json')
    if not dest.exists():
        request=urllib.request.build_opener()
        with request.open(f'https://pypi.org/pypi/{name}/{ver}/json',timeout=16) as response:
            assert response.geturl().startswith('https://pypi.org/')
            data=json.load(response)
            assert canonical(data['info']['name'])==name and data['info']['version']==ver
            obj={'requirements':data['info'].get('requires_dist') or [],'files':[
                {k:row[k] for k in ('filename','size','url','requires_python')}|{'sha256':row['digests']['sha256']}
                for row in data['urls'] if not row['yanked'] and ('manylinux' in row['filename'] and 'x86_64' in row['filename'] or 'none-any.whl' in row['filename'] or name=='sox' and row['filename'].endswith('tar.gz'))]}
            dest.write_text(json.dumps(obj),encoding='utf8')
    return json.loads(dest.read_text(encoding='utf8'))
def lock(minor):
    env=default_environment()|dict(os_name='posix',sys_platform='linux',platform_machine='x86_64',platform_system='Linux',python_version=f'3.{minor}',python_full_version=f'3.{minor}.12',extra='')
    platforms=[f'manylinux_2_{v}_x86_64' for v in range(28,11,-1)]+['manylinux2014_x86_64','manylinux2010_x86_64','manylinux1_x86_64']
    tags=list(cpython_tags((3,minor),[f'cp3{minor}'],platforms))+list(compatible_tags((3,minor),interpreter=f'cp3{minor}',platforms=platforms))
    want,have={},{}
    def record(line):
        r=Requirement(line)
        if r.marker and not r.marker.evaluate(env):return
        n=canonical(r.name)
        # qwen-tts only imports gradio in its separately launched demo. No web server here.
        if n=='gradio':return
        v=want.get(n) or BASE_PIN.get(n) or next((s.version for s in r.specifier if s.operator=='=='),None)
        if not v:v=local.version(n).split('+')[0]
        if v not in r.specifier: raise RuntimeError((n,v,line))
        want[n]=v
    for dep in REQ: record(dep)
    with cf.ThreadPoolExecutor(7) as pool:
        while len(want)!=len(have):
            batch={pool.submit(retrieve,(n,v)):(n,v) for n,v in want.items() if n not in have}
            for job in cf.as_completed(batch):
                n,v=batch[job]
                try:
                    data=job.result()
                    files=[]
                    for row in data['files']:
                        if env['python_full_version'] not in SpecifierSet(row['requires_python'] or ''):continue
                        assert urlparse(row['url']).hostname=='files.pythonhosted.org'
                        if n=='sox' and row['filename'].endswith('.tar.gz'):
                            files.append((0,row))
                            continue
                        if not row['filename'].endswith('.whl'):continue
                        matches=parse_wheel_filename(row['filename'])[3].intersection(tags)
                        if matches:files.append((min(tags.index(tag) for tag in matches),row))
                    if not files:raise RuntimeError('no compatible file')
                    pick=min(files,key=lambda t:t[0])[1]
                    have[n]={'name':n,'version':v,**pick}
                    for dep in data['requirements']:record(dep)
                except Exception as e:print('ERROR',n,v,str(e),flush=True);raise
    obj={'schema':1,'target':f'cp3{minor}', 'files':[have[n] for n in sorted(have)]}
    (BASE/f'lock-cp3{minor}.json').write_text(json.dumps(obj,indent=2,sort_keys=True)+'\n',encoding='utf8')
    print(obj['target'],len(have),sum(v['size'] for v in have.values()),flush=True)
if __name__=='__main__':
    for minor in (12,10,11):lock(minor)
