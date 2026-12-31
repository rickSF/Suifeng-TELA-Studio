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

def gpu_free():
    smi = shutil.which('nvidia-smi', path=CLEAN['PATH'])
    need(smi, 503, '无法检测 GPU')
    value = subprocess.check_output([smi, '--query-gpu=memory.free','--format=csv,noheader,nounits'],
        timeout=6, stderr=subprocess.DEVNULL, env=CLEAN, text=True).strip()
    need(value.isdecimal(), 503, '仅支持单卡实例')
    return int(value)

DEFAULTS = dict(width=896,height=512,seconds=2,fps=25,steps=16,shift=7,audioShift=3,spark=False)

def settings(payload):
    if 'settings' not in payload:
        return DEFAULTS.copy()
    value = payload['settings']
    need(type(value) is dict and value.keys()==DEFAULTS.keys())
    for key in ('width','height','seconds','steps'):
        need(type(value[key]) is int)
    w,h = value['width'],value['height']
    need(192<=w<=1280 and 192<=h<=1280 and w%16==h%16==0 and w*h<=1280*720)
    need(1<=value['seconds']<=10 and 1<=value['steps']<=32)
    need(type(value['spark']) is bool and value['fps'] in (12.5,25))
    for key in ('shift','audioShift'):
        need(type(value[key]) in (float,int) and 0.1<=value[key]<=20)
    return value

def arguments(opts):
    frames = 49 if opts['seconds']==2 and opts['fps']==25 else int(opts['seconds']*opts['fps']+0.5)
    return [f"{opts['width']}x{opts['height']}",str(frames),str(opts['fps']),str(opts['steps']),
            str(opts['shift']),str(opts['audioShift']),'on' if opts['spark'] else 'off']

def validate(payload):
    need(isinstance(payload,dict) and set(payload)-{'settings'} == {'prompt','seed','request'})
    p, seed, key = payload['prompt'], payload['seed'], payload['request']
    need(type(seed) is int and 0 <= seed <= 2147483647)
    need(isinstance(key,str) and re.fullmatch('[0-9a-f]{32}', key))
    need(isinstance(p,str) and 0 < len(p.strip()) <= 1200 and not re.search(r'[\x00-\x08\x0b-\x1f\x7f\ud800-\udfff]',p))
    return p.strip(), seed, key, settings(payload)

def ready():
    path = BASE / 'render.sh'
    return path.is_file() and path.resolve()==path and not (path.stat().st_mode & 0o022)

def public(job):
    return {"request":job["key"]} | {k:job[k] for k in ('id','state','seed','started','finished','settings')}

def render(job, prompt):
    global active, render_proc
    directory = JOBS / job['id']
    state = 'failed'
    try:
        directory.mkdir(mode=0o700)
        source = directory / 'input.txt'
        video = directory / 'output.mp4'
        source.write_text(prompt, encoding='utf8')
        cmd = ['/bin/bash',str(BASE/'render.sh'),str(source),str(video),str(job['seed']),*arguments(job['settings'])]
        with subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                              close_fds=True, env=CLEAN, cwd=BASE, start_new_session=True) as child:
            render_proc = child
            try:
                code = child.wait(timeout=3600)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, signal.SIGKILL)
                raise
            finally:
                render_proc = None
        if code == 0 and not video.is_symlink() and video.is_file() and video.stat().st_size > 32:
            with video.open('rb') as f:
                if f.read(8)[4:] == b'ftyp':
                    state = 'done'
    except Exception:
        pass
    finally:
        try:
            (directory/'input.txt').unlink(missing_ok=True)
        finally:
            with guard:
                job.update(state=state, finished=int(time.time()))
                active = None

def submit(payload, owner, cookie):
    global active
    prompt, seed, key, opts = validate(payload)
    digest = hashlib.sha256(json.dumps([seed,prompt,opts],sort_keys=True).encode()).digest()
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
        job = dict(id=active, state='running', owner=owner, seed=seed, key=key, digest=digest, settings=opts,
                   started=int(time.time()), finished=None)
        with guard:
            tasks[active] = job
            threading.Thread(target=render, args=(job, prompt), daemon=True).start()
            return public(job)
    except Exception:
        with guard:
            tasks.pop(active,None)
            active = None
        raise

class Handler(BaseHTTPRequestHandler):
    server_version = 'Studio'
    sys_version = ''
    timeout = 15

    def log_message(self,*args):
        pass

    def start(self,code,kind,size):
        self.send_response(code)
        self.send_header('Content-Type',kind)
        self.send_header('Content-Length',str(size))
        self.send_header('Cache-Control','private, no-store')
        self.send_header('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'")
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
            need(self.path=='/magi2/render',404)
            need(self.headers.get('Origin')==origin and self.headers.get('X-Studio-Magi')=='1',403)
            need(self.headers.get_content_type()=='application/json',415)
            payload=json.loads(self.body(16384).decode('utf8'))
            return self.reply(202,submit(payload,owner,cookie))
        if self.path in FILES:
            file,mime=FILES[self.path]
            return self.reply(200,(UI/file).read_bytes(),mime)
        if self.path=='/magi2/status':
            with guard:
                items=[public(item) for item in reversed(tasks.values()) if item['owner']==owner][:25]
                result={'parameterVersion':1,'ready':ready(),'jobs':items,'busy':bool(active or pending)}
            return self.reply(200,result)
        m=re.fullmatch(r'/magi2/video/([a-f0-9]{32})',self.path)
        need(m,404)
        with guard:
            job=tasks.get(m[1])
            need(job and job['owner']==owner and job['state']=='done',404)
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
    ThreadingHTTPServer(('127.0.0.1',18190),Handler).serve_forever()
