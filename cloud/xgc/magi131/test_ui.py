"""Offline synthetic requests only. No GPU, models, real sessions or production paths."""
import http.client, json, sys, tempfile, threading, time, unittest
from pathlib import Path
from unittest.mock import patch
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import server131 as s
import install as i

HOST='a'*16+'-80.container.x-gpu.com'
COOKIE='tela_session='+'A'*48
OTHER='tela_session='+'B'*48
HEAD={'Host':HOST,'Cookie':COOKIE,'Origin':'https://'+HOST,'Content-Type':'application/json','X-Studio-Magi':'1'}
DATA={'prompt':'镜头穿过松林','seed':42,'request':'a'*32}
RUN='/magi2/render'
GPU='/api/invoke/quick_run_video?async=1'

class Studio(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def do_GET(self):
        cookie=self.headers.get('Cookie')
        self.send_response(200)
        self.send_header('Content-Type','application/json')
        self.end_headers()
        self.wfile.write(json.dumps({'authRequired':self.server.required,'authenticated':cookie in [COOKIE,OTHER],
                                     'activeTasks':self.server.work,'liveJobs':{}}).encode())
    def do_POST(self):
        assert self.headers.get('Cookie')==COOKIE
        self.server.received=(self.path,self.headers.get('X-Tela-Async'), self.headers.get('Content-Type'),
                              self.rfile.read(int(self.headers.get('Content-Length','0'))))
        self.server.started.set()
        self.server.release.wait(timeout=4)
        self.send_response(202)
        self.send_header('Content-Type','application/json')
        self.end_headers()
        self.wfile.write(b'{"task":"ok"}')

class Tests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp=tempfile.TemporaryDirectory(dir=Path(__file__).parent)
        root=Path(cls.tmp.name)
        s.BASE=root
        (root/'render132.sh').write_bytes(b'')
        (root/'render132.sh').chmod(0o700)
        s.LIVE=root/'live'
        s.LIVE.write_text('server_name '+HOST+';')
        s.JOBS=root/'jobs'
        s.JOBS.mkdir()
        cls.mock=ThreadingHTTPServer(('127.0.0.1',0),Studio)
        cls.web=ThreadingHTTPServer(('127.0.0.1',0),s.Handler)
        s.STUDIO=cls.mock.server_address
        for obj in [cls.mock,cls.web]:
            threading.Thread(target=obj.serve_forever,daemon=True).start()
    @classmethod
    def tearDownClass(cls):
        for obj in [cls.mock,cls.web]:
            obj.shutdown()
            obj.server_close()
        cls.tmp.cleanup()
    def setUp(self):
        if sys.platform=='win32':
            fake=patch.object(s,'ready',return_value=True)
            fake.start()
            self.addCleanup(fake.stop)
        self.mock.required=True
        self.mock.work=[]
        self.mock.release=threading.Event()
        self.mock.started=threading.Event()
        s.tasks.clear()
        s.active=None
        s.pending=0
    def call(self,path,body=None,**headers):
        conn=http.client.HTTPConnection(*self.web.server_address,timeout=7)
        conn.request('GET' if body is None else 'POST',path,None if body is None else json.dumps(body),HEAD|headers)
        r=conn.getresponse()
        data=r.read()
        conn.close()
        return r.status,data
    def test_auth(self):
        for path in list(s.FILES)+['/magi2/status','/magi2/video/'+'a'*32]:
            for bad in ('',COOKIE+'; '+OTHER,'tela_session='+'Z'*48):
                self.assertEqual(401,self.call(path,Cookie=bad)[0])
        self.assertEqual(200,self.call('/magi2/')[0])
        self.mock.required=False
        self.assertEqual(401,self.call('/magi2/')[0])
    def test_v12_auth_required_during_render(self):
        s.active='a'*32
        for bad in ('',COOKIE+'; '+OTHER,'tela_session='+'Z'*48):
            code, data=self.call(GPU,{},Cookie=bad)
            self.assertEqual(code,401)
            self.assertEqual(json.loads(data)['code'],'AUTH_REQUIRED')
        self.assertFalse(self.mock.started.is_set())
        self.assertEqual(self.call(GPU,{})[0],409)
    def test_legacy_request_preservation(self):
        self.mock.release.set()
        query=GPU+'&request_id=dc2a54f8-439b-4766-8464-fc5938df7ed2'
        args={'request':{'prompt':'山海','size':[256,144]}}
        self.assertEqual(self.call(query,args,**{'X-Tela-Async':'1'}),(202,b'{"task":"ok"}'))
        self.assertEqual(self.mock.received,(query,'1','application/json',json.dumps(args).encode()))
        conn=http.client.HTTPConnection(*self.web.server_address,timeout=4)
        conn.putrequest('POST','/api/invoke/engine_start',skip_host=True)
        conn.putheader('Host',HOST)
        conn.putheader('Cookie',COOKIE)
        conn.endheaders()
        res=conn.getresponse()
        self.assertEqual(res.status,202)
        res.read()
        conn.close()
        self.assertEqual(self.mock.received,('/api/invoke/engine_start',None,None,b''))
        for cmd in ('engine_status','engine_stop','cancel_render_jobs','get_config','get_project','list_projects'):
            self.assertFalse(s.GPU_ROUTE.fullmatch('/api/invoke/'+cmd))
    def test_reject(self):
        for header in [{'Origin':'https://example.org'},{'Host':'127.0.0.1'},{'Authorization':'reject'},{'X-Studio-Magi':'0'}]:
            self.assertEqual(403,self.call(RUN,DATA,**header)[0])
        for changes in [{'seed':True},{'seed':2**31},{'prompt':'\x00'},{'prompt':'x'*1201},{'request':'../'},{'path':'some.txt'}]:
            self.assertEqual(400,self.call(RUN,DATA|changes)[0])
        self.assertEqual(404,self.call('/magi2/../server.py')[0])
    def test_unavailable(self):
        with patch.object(s, 'ready',return_value=False):
            self.assertFalse(json.loads(self.call('/magi2/status')[1])['ready'])
            self.assertEqual(503,self.call(RUN,DATA)[0])
    def test_gate(self):
        self.mock.work=[{'status':'running'}]
        self.assertEqual(409,self.call(RUN,DATA)[0])
        self.mock.work=[]
        with patch.object(s,'gpu_free',return_value=44*1024-1):
            self.assertEqual(409,self.call(RUN,DATA)[0])
        self.assertIsNone(s.active)
    def test_v12_running(self):
        result=[]
        t=threading.Thread(target=lambda:result.append(self.call(GPU,{})))
        t.start()
        self.assertTrue(self.mock.started.wait(timeout=3))
        self.assertEqual(409,self.call(RUN,DATA)[0])
        self.mock.release.set()
        t.join(5)
        self.assertEqual(result,[(202,b'{"task":"ok"}')])
    def test_render(self):
        release=threading.Event()
        def run(job,prompt,extra):
            release.wait(timeout=5)
            with s.guard:
                s.active=None
                job.update(state='done',finished=job['started']+3)
        with patch.object(s,'render',run),patch.object(s,'gpu_free',return_value=44*1024):
            code,data=self.call(RUN,DATA)
            self.assertEqual(code,202)
            self.assertEqual(self.call(RUN,DATA),(202,data))
            self.assertEqual(self.call(RUN,DATA|{'seed':4})[0],409)
            self.assertEqual(self.call(RUN,DATA|{'request':'b'*32})[0],409)
            self.assertEqual(self.call(GPU,{})[0],409)
            self.assertEqual(json.loads(self.call('/magi2/status',Cookie=OTHER)[1])['jobs'],[])
            release.set()
            for _ in range(50):
                if not s.active: break
                time.sleep(.01)
        ident=json.loads(data)['id']
        path=s.JOBS/ident
        self.assertTrue(path.is_dir())
        (path/'output.mp4').write_bytes(b'1234ftyp'+b'D'*48)
        url='/magi2/video/'+ident
        self.assertEqual(self.call(url,Cookie=OTHER)[0],404)
        self.assertEqual(self.call(url,Range='bytes=4-7'),(206,b'ftyp'))
        self.assertEqual(self.call(url,Range='bytes=200-')[0],416)
        self.assertEqual(self.call(url)[0],200)
    def test_template(self):
        path=Path(__file__).resolve().parent/'template.fixture'
        raw=path.read_bytes()
        new=i.patch(raw.decode()).encode()
        result=i.render(new,HOST)
        self.assertNotIn(b'@@',result)
        self.assertIn(b'/magi2/',result)
        self.assertIn(b'127.0.0.1:8188',result)
        self.assertIn(b'127.0.0.1:18189',result)
        with self.assertRaises(RuntimeError): i.patch(new.decode())
        before=(i.digest(raw)+'  '+i.CONF+'\n').encode()
        after=i.updated_manifest(before,raw,new)
        self.assertEqual(i.updated_manifest(after,new,raw),before)
        with self.assertRaises(RuntimeError): i.updated_manifest(after,raw,new)

    def test_cancel_and_progress(self):
        import hashlib
        key=HEAD['Cookie'] if 'Cookie' in HEAD else COOKIE
        ident='c'*32
        owner=hashlib.sha256(key.encode()).digest()
        job=dict(id=ident,key='e'*32,owner=owner,state='running',settings=s.DEFAULTS,started=int(time.time())-50,finished=None,seed=1)
        s.tasks[ident]=job
        s.active=ident
        folder=s.JOBS/ident
        folder.mkdir()
        ts=int(time.time())
        (folder/'engine.log').write_text(f'MAGI_PROGRESS sample 0 8 {ts-20}\nMAGI_PROGRESS sample 2 8 {ts}\n')
        step=json.loads(self.call('/magi2/status')[1])['jobs'][0]['progress']
        self.assertEqual(step['step'],2)
        self.assertIsNone(step['kernels'])
        with (folder/'engine.log').open('a') as f:
            print('MAGI_ATTN step=3 rows=115000 native=0 sage=40 sol=47',file=f)
        self.assertEqual(s.progress(job)['kernels'],[0,40,47])
        self.assertTrue(55<=step['eta']<=60)
        path='/magi2/cancel/'+ident
        self.assertEqual(self.call(path,{},Cookie=OTHER)[0],404)
        self.assertEqual(self.call(path,{},Origin='https://other.invalid')[0],403)
        self.assertEqual(self.call(path,{'x':1})[0],400)
        self.assertEqual(self.call(path,{})[0],200)
        self.assertEqual(self.call(path,{})[0],200)
        self.assertEqual(job['state'],'cancelling')
        job['state']='done'
        self.assertEqual(self.call(path,{})[0],409)

    @unittest.skipIf(sys.platform=='win32','Linux render process group')
    def test_stop_group(self):
        import subprocess,os,signal
        child=subprocess.Popen(['bash','-c','sleep 60 & wait'],start_new_session=True)
        try:
            time.sleep(.15)
            s.stop_group(child)
            self.assertIsNotNone(child.poll())
        finally:
            if child.poll() is None:os.killpg(child.pid,signal.SIGKILL)

    def test_speed(self):
        default=s.settings({})
        self.assertEqual(s.arguments(default)[:4],['896x512','49','25','16'])
        self.assertEqual(s.arguments(default)[-3:],['off','0','native'])
        self.assertEqual(s.arguments(default|dict(seconds=10))[1],'250')
        self.assertEqual(s.arguments(default|dict(fps=20,dmd2=True,attention='hybrid'))[-3:],['on','2','hybrid'])
        for mode in ('sage','sol','hybrid'):
            self.assertEqual(s.settings({'settings':default|dict(attention=mode)})['attention'],mode)
            with self.assertRaises(s.Reject):s.settings({'settings':default|dict(attention=mode,spark=True)})
        with self.assertRaises(s.Reject):s.settings({'settings':default|dict(attention='x')})
        default.pop('attention')
        old=default.copy()
        old.pop('dmd2')
        old.update(fps=25,steps=16)
        self.assertEqual(s.arguments(s.settings({'settings':old}))[-3:],['off','0','native'])
        with self.assertRaises(s.Reject):s.settings({'settings':default|dict(dmd2='1')})

    def test_mixed(self):
        import base64,subprocess,os
        with tempfile.TemporaryDirectory() as tmp:
            d=Path(tmp)
            def make(name,src):
                subprocess.run(['ffmpeg','-loglevel','error','-f','lavfi','-i',src,'-t','0.4' if name.endswith('png') else '2.2','-threads','1',str(d/name)],check=True)
                return base64.b64encode((d/name).read_bytes()).decode()
            im=make('a.png','testsrc=size=192x192:rate=1')
            vid=make('v.mp4','testsrc2=size=192x192:rate=25')
            au=make('s.wav','anoisesrc=color=pink:amplitude=0.01')
            media=[dict(kind=k,data=b) for k,b in [('first',im),('image',im),('image',im),('video',vid),('audio',au)]]
            payload=DATA|{'media':media}
            grabbed=[]
            def fake(job,prompt,extra):
                grabbed.extend(extra)
            with patch.object(s,'capabilities',return_value=list(s.KINDS)),patch.object(s,'CLEAN',dict(os.environ)),patch.object(s,'gpu_free',return_value=48000),patch.object(s,'render',fake):
                code,data=self.call(RUN,payload)
                self.assertEqual(code,202,data)
                for _ in range(50):
                    if grabbed:break
                    time.sleep(.01)
                self.assertEqual(grabbed[::2],['--first-frame']+['--ref']*4)
                self.assertEqual(self.call(RUN,payload),(code,data))
                self.assertEqual(self.call(RUN,DATA|{'media':media[:-1]})[0],409)
                self.assertNotIn(im[:50].encode(),self.call('/magi2/status')[1])

    def test_reject_media(self):
        with patch.object(s,'capabilities',return_value=list(s.KINDS)),patch.object(s,'gpu_free',return_value=48000):
            for media,code in [([],400),([{'kind':'video','data':'@@'}],415),([{'kind':'audio','data':'AAAA'}],415),([{'kind':'image','data':'AAAA','path':'oops'}],400),([{'kind':'first','data':'iVBORw0KGgo='}]*2,400)]:
                self.assertEqual(self.call(RUN,DATA|{'media':media})[0],code)
        self.assertEqual(self.call(RUN,DATA|{'media':[dict(kind='first',data='AAAA')]})[0],503)
        self.assertFalse(s.active)

if __name__=='__main__':unittest.main()
