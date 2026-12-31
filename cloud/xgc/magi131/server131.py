"""Private XGC MAGI2 adjunct. No API key, bearer token or Jupyter access."""
import hashlib, http.client, json, os, re, secrets, shutil, signal, subprocess
import threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

UI = Path(__file__).resolve().parent
BASE = UI.parent
JOBS = BASE / 'jobs'
LIVE = Path('/dev/shm/suifeng-studio/active.conf')
STUDIO = ('127.0.0.1', 8188)
GPU_ROUTE = re.compile((UI / 'gateway.inc').read_text().split('location ~ ')[1].split(' {')[0])
FILES = {'/magi2/': ('index.html', 'text/html; charset=utf-8'),
         '/magi2/app.js': ('app.js', 'application/javascript; charset=utf-8'),
         '/magi2/style.css': ('style.css', 'text/css; charset=utf-8')}
guard = threading.Lock()
active = None
pending = 0
tasks = {}
render_proc = None
CLEAN = dict(HOME='/root', LANG='C.UTF-8', PATH='/usr/local/nvidia/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
             LD_LIBRARY_PATH='/usr/local/nvidia/lib64:/usr/local/nvidia/lib:/usr/local/cuda/lib64:/usr/lib/x86_64-linux-gnu')
for key in ('CUDA_VISIBLE_DEVICES', 'NVIDIA_VISIBLE_DEVICES', 'NVIDIA_DRIVER_CAPABILITIES'):
    if key in os.environ:
        CLEAN[key] = os.environ[key]

class Reject(Exception):
    pass

def need(ok, code=400, reason='请求无效'):
    if not ok:
        raise Reject(code, reason)

def host():
    names = re.findall(r'^\s*server_name ([a-z0-9]{16}-80\.container\.x-gpu\.com);', LIVE.read_text(), re.M)
    need(len(names) == 1, 503, '工作台网关尚未就绪')
    return names[0]

def studio(path, cookie):
    conn = http.client.HTTPConnection(*STUDIO, timeout=5)
    try:
        conn.request('GET', path, headers={'Cookie': cookie, 'Host': host(), 'Connection': 'close'})
        res = conn.getresponse()
        need(res.status == 200, 401 if res.status == 401 else 503, '请先登录 V12 工作台')
        need(res.getheader('Content-Type','').startswith('application/json'), 503)
        return json.loads(res.read(2**20))
    finally:
        conn.close()

def legacy_jobs(cookie):
    # Only this boot has an older service. Its authenticated status is the ACL.
    if not Path('/dev/shm/magi131-legacy').is_file():return []
    conn=http.client.HTTPConnection('127.0.0.1',18190,timeout=2)
    try:
        conn.request('GET','/magi2/status',headers={'Cookie':cookie,'Host':host(),'Connection':'close'})
        response=conn.getresponse()
        if response.status==200:
            return json.loads(response.read(1024**2)).get('jobs',[])
    except (OSError,ValueError,http.client.HTTPException):
        pass
    finally:conn.close()
    return []

def gpu_free():
    smi = shutil.which('nvidia-smi', path=CLEAN['PATH'])
    need(smi, 503, '无法检测 GPU')
    value = subprocess.check_output([smi, '--query-gpu=memory.free','--format=csv,noheader,nounits'],
        timeout=6, stderr=subprocess.DEVNULL, env=CLEAN, text=True).strip()
    need(value.isdecimal(), 503, '仅支持单卡实例')
    return int(value)

DEFAULTS = dict(width=896,height=512,seconds=2,fps=25,steps=16,dmd2=False,attention='native',shift=7,audioShift=3,spark=False)

import base64, binascii, tempfile
KINDS={'first':1,'image':10,'video':5,'audio':5}
def capabilities():
    if not (BASE/'v131/bin/tela').is_file():return []
    kinds=['audio']
    if (BASE/'models/image/wan2.2_vae.safetensors').is_file():
        kinds.append('first')
        if (BASE/'v131/models/vision.safetensors').is_file() and (BASE/'v131/models/tokenizer.json').is_file():kinds+=['image','video']
    return kinds

def decode_media(payload):
    if 'media' not in payload:return []
    assets=payload['media']
    need(type(assets) is list and 1<=len(assets)<=20)
    counts=dict.fromkeys(KINDS,0)
    total=0
    result=[]
    for a in assets:
        need(type(a) is dict and set(a)=={'kind','data'} and type(a['data']) is str)
        k=a['kind']
        need(type(k) is str and k in KINDS)
        need(k in capabilities(),503,'缺少对应的编码器')
        counts[k]+=1
        need(counts[k]<=KINDS[k])
        try:raw=base64.b64decode(a['data'],validate=True)
        except (ValueError,binascii.Error):raise Reject(415,'素材编码无效')
        total+=len(raw)
        need(total<=32*1024**2,413)
        ext=next((e for b,e in [(b'\x89PNG\r\n\x1a\n','png'),(b'\xff\xd8\xff','jpg'),(b'fLaC','flac'),(b'ID3','mp3')] if raw.startswith(b)),None)
        if raw[:4]==b'RIFF':ext={b'WEBP':'webp',b'WAVE':'wav'}.get(raw[8:12])
        elif raw[4:8]==b'ftyp':ext='mp4'
        elif ext is None and len(raw)>2 and raw[0]==255 and raw[1]&224==224:ext='mp3'
        need(ext in (['mp4'] if k=='video' else ['wav','mp3','flac'] if k=='audio' else ['png','jpg','webp']),415)
        result.append((k,ext,raw))
    return result

def stage_media(directory,assets):
    args=[]
    durations=dict(audio=0.,video=0.)
    for i,(kind,ext,data) in enumerate(assets):
        f=directory/f'asset-{i}.{ext}'
        f.write_bytes(data)
        try:
            probe=json.loads(subprocess.check_output(['ffprobe','-v','error','-protocol_whitelist','file','-format_whitelist','png_pipe,jpeg_pipe,webp_pipe,mov,mp3,flac,wav','-show_entries','stream=codec_type,width,height,codec_name:format=duration','-of','json',str(f)],timeout=10,stderr=subprocess.DEVNULL,env=CLEAN))
            streams=probe['streams']
            if kind!='audio':
                v=next(x for x in streams if x['codec_type']=='video')
                need(0<v['width']<=8192 and 0<v['height']<=8192 and v['width']*v['height']<=20000000,415)
                if kind=='video':need(v['width']*v['height']<=3840*2160,415)
            else:need(any(x['codec_type']=='audio' for x in streams),415)
            if kind in durations:
                duration=float(probe['format']['duration'])
                durations[kind]+=duration
                need(2<=duration<=30 and durations[kind]<=60,415)
        except (ValueError,KeyError,StopIteration,subprocess.SubprocessError):raise Reject(415,'素材解码失败或时长超过限制')
        args.extend(['--first-frame' if kind=='first' else '--ref',str(f)])
    return args

def settings(payload):
    if 'settings' not in payload:
        return DEFAULTS.copy()
    value = payload['settings']
    need(type(value) is dict)
    # A legacy request with explicit settings keeps its original sampler.
    value={'dmd2':False,'attention':'native',**value}
    need(value.keys()==DEFAULTS.keys() and type(value['dmd2']) is bool)
    need(value['attention'] in ('native','sage','sol','hybrid') and not (value['spark'] and value['attention']!='native'))
    for key in ('width','height','seconds','steps'):
        need(type(value[key]) is int)
    w,h = value['width'],value['height']
    need(192<=w<=1280 and 192<=h<=1280 and w%16==h%16==0 and w*h<=1280*720)
    need(1<=value['seconds']<=10 and 1<=value['steps']<=32)
    need(type(value['spark']) is bool and value['fps'] in (12.5,20,25))
    for key in ('shift','audioShift'):
        need(type(value[key]) in (float,int) and 0.1<=value[key]<=20)
    return value

def arguments(opts):
    source_fps=12.5 if opts['fps']==20 else opts['fps']
    frames = 49 if opts['seconds']==2 and opts['fps']==25 else int(opts['seconds']*source_fps+0.5)
    return [f"{opts['width']}x{opts['height']}",str(frames),str(source_fps),str(opts['steps']),
            str(opts['shift']),str(opts['audioShift']),'on' if opts['spark'] else 'off','on' if opts['dmd2'] else 'off',
            str(opts['seconds'] if opts['fps']==20 else 0),opts['attention']]

def validate(payload):
    need(isinstance(payload,dict) and set(payload)-{'settings','media'} == {'prompt','seed','request'})
    p, seed, key = payload['prompt'], payload['seed'], payload['request']
    need(type(seed) is int and 0 <= seed <= 2147483647)
    need(isinstance(key,str) and re.fullmatch('[0-9a-f]{32}', key))
    need(isinstance(p,str) and 0 < len(p.strip()) <= 1200 and not re.search(r'[\x00-\x08\x0b-\x1f\x7f\ud800-\udfff]',p))
    return p.strip(), seed, key, settings(payload)

def ready():
    path = BASE / 'render132.sh'
    return path.is_file() and path.resolve()==path and not (path.stat().st_mode & 0o022)

def progress(job):
    path=JOBS/job['id']/'engine.log'
    events=[]
    hits=[]
    if path.is_file() and not path.is_symlink():
        with path.open('rb') as f:
            f.seek(max(0,path.stat().st_size-131072))
            log=f.read()
            hits=re.findall(rb'MAGI_ATTN step=\d+ rows=\d+ native=(\d+) sage=(\d+) sol=(\d+)',log)
            events=re.findall(rb'MAGI_PROGRESS (encode|sample|decode|save) (\d+) (\d+) (\d+)',log)
    now=int(time.time())
    phase,step,total='load',0,job['settings']['steps']
    eta=None
    if events:
        raw,k,t,ts=events[-1]
        phase,step,total=raw.decode(),int(k),int(t)
        starts=[int(e[3]) for e in events if e[0]==b'sample' and int(e[1])==0]
        if phase=='sample' and 0<step<total and starts and int(ts)>starts[-1]:
            history=[(int(e[1]),int(e[3])) for e in events if e[0]==b'sample' and 0<int(e[1])<step]
            prev,at=history[-3] if len(history)>=3 else (history[0] if history else (0,starts[-1]))
            eta=max(1,round((int(ts)-at)*(total-step)/(step-prev))-(now-int(ts)))
    if job['state']=='done':step=total
    return dict(kernels=[int(x) for x in hits[-1]] if hits else None,stage=phase,step=step,steps=total,elapsed=max(0,(job['finished'] or now)-job['started']),eta=eta if job['state']=='running' else None)

def public(job):
    return {"request":job["key"],"progress":progress(job)} | {k:job[k] for k in ('id','state','seed','started','finished','settings')}

def cancel(ident,owner):
    with guard:
        job=tasks.get(ident)
        need(job and job['owner']==owner,404,'找不到当前会话的任务')
        if job['state'] in ('cancelled','cancelling'):return public(job)
        need(active==ident and not job.get('finishing') and job['state']=='running',409,'任务已结束')
        if render_proc is not None:need(render_proc.poll() is None,409,'任务正在收尾')
        job['state']='cancelling'
        return public(job)

def stop_group(child):
    try:os.killpg(child.pid,signal.SIGTERM)
    except ProcessLookupError:return
    # Wait for the entire group, including the engine started by the shell.
    deadline=time.monotonic()+4
    while time.monotonic()<deadline:
        child.poll()
        try:os.killpg(child.pid,0)
        except ProcessLookupError:return
        time.sleep(.1)
    try:os.killpg(child.pid,signal.SIGKILL)
    except ProcessLookupError:pass
    child.wait()

def render(job, prompt, extra):
    global active, render_proc
    directory = JOBS / job['id']
    state = 'failed'
    try:

        source = directory / 'input.txt'
        video = directory / 'output.mp4'
        source.write_text(prompt, encoding='utf8')
        cmd = ['/bin/bash',str(BASE/'render132.sh'),str(source),str(video),str(job['seed']),*arguments(job['settings']),*extra]
        with subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                              close_fds=True, env=CLEAN, cwd=BASE, start_new_session=True) as child:
            with guard:render_proc=child
            deadline=time.monotonic()+3600
            while True:
                with guard:
                    cancelled=job['state']=='cancelling'
                    code=child.poll()
                    if code is not None:
                        job['finishing']=True
                        break
                if cancelled or time.monotonic()>=deadline:
                    stop_group(child)
                    code=child.wait()
                    break
                time.sleep(.2)
        if code == 0 and not video.is_symlink() and video.is_file() and video.stat().st_size > 32:
            with video.open('rb') as f:
                if f.read(8)[4:] == b'ftyp':
                    state = 'done'
    except Exception:
        pass
    finally:
        try:
            for f in directory.glob('asset-*'):f.unlink(missing_ok=True)
            (directory/'input.txt').unlink(missing_ok=True)
        finally:
            with guard:
                render_proc=None
                if job['state']=='cancelling':
                    state='cancelled'
                    try:(directory/'output.mp4').unlink(missing_ok=True)
                    except OSError:pass
                job.update(state=state, finished=int(time.time()))
                active = None

def submit(payload, owner, cookie):
    global active
    prompt, seed, key, opts = validate(payload)
    assets=decode_media(payload)
    for kind,num in re.findall(r'@(image|audio|video)([0-9]+)',prompt,re.I):
        need(1<=int(num)<=sum(k==kind.lower() for k,_,_ in assets),422,'引用编号无对应素材')
    digest = hashlib.sha256(json.dumps([seed,prompt,opts,[(k,hashlib.sha256(b).hexdigest()) for k,_,b in assets]],sort_keys=True).encode()).digest()
    with guard:
        for item in tasks.values():
            if item['owner'] == owner and item['key'] == key:
                need(item['digest'] == digest, 409, '任务编号重复')
                return public(item)
        need(ready(),503,'模型尚未就绪')
        need(not active and not pending, 409, 'GPU 正忙，请等待当前任务完成')
        active = secrets.token_hex(16)
    try:
        snapshot = studio('/api/runtime-state',cookie)
        need(snapshot.get('liveJobs') == {} and snapshot.get('activeTasks') == [],409,'V12 仍有任务正在运行')
        need(gpu_free() >= 44 * 1024, 409, '空闲显存不足 44 GiB，请先在 V12 中释放显存')
        need(shutil.disk_usage(JOBS).free > 2 * 1024**3, 409, '可用磁盘不足 2 GiB')
        directory=JOBS/active
        directory.mkdir(mode=0o700)
        extra=stage_media(directory,assets)
        job = dict(id=active, state='running', owner=owner, seed=seed, key=key, digest=digest, settings=opts,
                   started=int(time.time()), finished=None)
        with guard:
            tasks[active] = job
            threading.Thread(target=render, args=(job, prompt, extra), daemon=True).start()
            return public(job)
    except Exception:
        with guard:
            if 'directory' in locals():
                for f in directory.glob('asset-*'):f.unlink(missing_ok=True)
            tasks.pop(active,None)
            active = None
        raise

class Handler(BaseHTTPRequestHandler):
    server_version = 'Studio'
    sys_version = ''
    timeout = 120

    def log_message(self,*args):
        pass

    def start(self,code,kind,size):
        self.send_response(code)
        self.send_header('Content-Type',kind)
        self.send_header('Content-Length',str(size))
        self.send_header('Cache-Control','private, no-store')
        self.send_header('Content-Security-Policy',"default-src 'self'; img-src 'self' blob:; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'")
        self.send_header('Cross-Origin-Resource-Policy','same-origin')
        self.send_header('X-Content-Type-Options','nosniff')

    def reply(self,code,data,kind='application/json; charset=utf-8'):
        if not isinstance(data,bytes):
            data=json.dumps(data,ensure_ascii=False).encode('utf8')
        self.start(code,kind,len(data))
        self.end_headers()
        self.wfile.write(data)

    def body(self,limit):
        need(not self.headers.get('Transfer-Encoding') and len(self.headers.get_all('Content-Length',[])) == 1)
        length = self.headers.get('Content-Length','')
        need(length.isdecimal() and len(length)<=9 and int(length)<=limit,413)
        data = self.rfile.read(int(length))
        need(len(data)==int(length))
        return data

    def forward(self,cookie):
        # Retain Studio's own authentication, task IDs, async semantics, content type and response.
        global pending
        # Rust's Option<Json<Value>> also accepts commands with no body.
        body = self.body(16*1024**2) if 'Content-Length' in self.headers or 'Transfer-Encoding' in self.headers else b''
        headers = {'Host':host(), 'Cookie':cookie, 'Connection':'close'}
        for k in ('Content-Type','Origin','X-Tela-Async','Accept'):
            if k in self.headers:
                headers[k]=self.headers[k]
        conn = http.client.HTTPConnection(*STUDIO, timeout=3600)
        with guard:
            need(not active,409,'MAGI2 正在使用 GPU，请等待生成完成')
            pending += 1
        try:
            conn.request('POST',self.path,body,headers)
            res=conn.getresponse()
            self.reply(res.status,res.read(),res.getheader('Content-Type','application/json'))
        finally:
            conn.close()
            with guard:
                pending -= 1

    def video(self,ident):
        path = JOBS / ident / 'output.mp4'
        need(path.is_file() and not path.is_symlink() and path.resolve()==path,404)
        size=path.stat().st_size
        low,high=0,size-1
        request=self.headers.get('Range')
        if request:
            m=re.fullmatch(r'bytes=(\d{1,18})-(\d{0,18})',request)
            need(m,416)
            low=int(m[1])
            if m[2]:
                high=min(int(m[2]),high)
            need(low<=high,416)
        self.start(206 if request else 200,'video/mp4',high-low+1)
        self.send_header('Accept-Ranges','bytes')
        self.send_header('Content-Disposition',f'inline; filename="MAGI2-{ident[:8]}.mp4"')
        if request:
            self.send_header('Content-Range',f'bytes {low}-{high}/{size}')
        self.end_headers()
        with path.open('rb') as f:
            f.seek(low)
            remaining = high-low+1
            while remaining:
                chunk=f.read(min(remaining,1024*1024))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)

    def route(self):
        name = host()
        need(self.headers.get_all('Host') == [name] and 'Authorization' not in self.headers,403)
        origin='https://'+name
        need(self.headers.get_all('Origin',[]) in ([],[origin]),403)
        cookies=[x.strip() for header in self.headers.get_all('Cookie',[]) for x in header.split(';')
                 if x.strip().startswith('tela_session=')]
        need(len(cookies)==1 and re.fullmatch(r'tela_session=[a-zA-Z0-9]{48}',cookies[0]),401,'请先登录 V12 工作台')
        cookie=cookies[0]
        # A revoked session must get AUTH_REQUIRED even while MAGI2 is active.
        status=studio('/api/auth/status',cookie)
        need(status.get('authenticated') is True and status.get('authRequired') is True,401,'请先登录 V12 工作台')
        if GPU_ROUTE.fullmatch(self.path.partition('?')[0]):
            need(self.command=='POST',405)
            return self.forward(cookie)
        owner=hashlib.sha256(cookie.encode()).digest()
        if self.command=='POST':
            cancel_id=re.fullmatch(r'/magi2/cancel/([a-f0-9]{32})',self.path)
            need(self.path=='/magi2/render' or cancel_id,404)
            need(self.headers.get('Origin')==origin and self.headers.get('X-Studio-Magi')=='1',403)
            need(self.headers.get_content_type()=='application/json',415)
            if cancel_id:
                need(json.loads(self.body(32))=={})
                return self.reply(200,cancel(cancel_id[1],owner))
            payload=json.loads(self.body(45*1024**2).decode('utf8'))
            return self.reply(202,submit(payload,owner,cookie))
        if self.path in FILES:
            file,mime=FILES[self.path]
            return self.reply(200,(UI/file).read_bytes(),mime)
        if self.path=='/magi2/status':
            with guard:
                items=[public(item) for item in reversed(tasks.values()) if item['owner']==owner][:25]
                result={'attentionVersion':1,'speedVersion':1,'cancelVersion':1,'media':capabilities(),'parameterVersion':1,'ready':ready(),'jobs':items,'busy':bool(active or pending)}
            result['jobs']=(items+legacy_jobs(cookie))[:25]
            return self.reply(200,result)
        m=re.fullmatch(r'/magi2/video/([a-f0-9]{32})',self.path)
        need(m,404)
        with guard:
            job=tasks.get(m[1])
            if job:need(job['owner']==owner and job['state']=='done',404)
        if not job:need(any(j.get('id')==m[1] and j.get('state')=='done' for j in legacy_jobs(cookie)),404)
        return self.video(m[1])

    def do_GET(self):
        try:
            self.route()
        except Reject as e:
            payload={'error':e.args[1]}
            if e.args[0]==401:
                payload['code']='AUTH_REQUIRED'
            self.reply(e.args[0],payload)
        except (ValueError,UnicodeError):
            self.reply(400,{'error':'输入格式无效'})
        except (BrokenPipeError, ConnectionResetError):
            return
        except Exception:
            self.reply(503,{'error':'工作台尚未就绪，请稍后重试'})

    do_POST = do_GET

def terminate(*_):
    if render_proc and render_proc.poll() is None:
        os.killpg(render_proc.pid,signal.SIGTERM)
    raise SystemExit(0)

if __name__=='__main__':
    os.umask(0o077)
    JOBS.mkdir(mode=0o700,exist_ok=True)
    need(JOBS.resolve()==JOBS and JOBS.stat().st_uid==0 and not (JOBS.stat().st_mode & 0o077))
    signal.signal(signal.SIGTERM,terminate)
    signal.signal(signal.SIGINT,terminate)
    ThreadingHTTPServer(('127.0.0.1',18191),Handler).serve_forever()
