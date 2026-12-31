"""Offline synthetic requests only. No GPU, models, real sessions or production paths."""
import http.client, json, sys, tempfile, threading, time, unittest
from pathlib import Path
from unittest.mock import patch
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import server as s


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
        s.UI=root
        (root/"index.html").write_text("fixture")
        (root/'render.sh').write_bytes(b'')
        (root/'render.sh').chmod(0o700)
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
        def run(job,prompt):
            release.wait(timeout=5)
            with s.guard:
                s.active=None
                job.update(state='done',finished=job['started']+3)
        with patch.object(s,'render',run),patch.object(s,'gpu_free',return_value=44*1024):
            code,data=self.call(RUN,DATA)
            self.assertEqual(code,202)
            self.assertEqual(self.call(RUN,DATA),(202,data))
            self.assertEqual(self.call(RUN,DATA|{'seed':4})[0],409)
            self.assertEqual(self.call(RUN,DATA|dict(settings=s.DEFAULTS|dict(steps=4)))[0],409)
            self.assertEqual(self.call(RUN,DATA|{'request':'b'*32})[0],409)
            self.assertEqual(self.call(GPU,{})[0],409)
            self.assertEqual(json.loads(self.call('/magi2/status',Cookie=OTHER)[1])['jobs'],[])
            release.set()
            for _ in range(50):
                if not s.active: break
                time.sleep(.01)
        ident=json.loads(data)['id']
        path=s.JOBS/ident
        path.mkdir()
        (path/'output.mp4').write_bytes(b'1234ftyp'+b'D'*48)
        url='/magi2/video/'+ident
        self.assertEqual(self.call(url,Cookie=OTHER)[0],404)
        self.assertEqual(self.call(url,Range='bytes=4-7'),(206,b'ftyp'))
        self.assertEqual(self.call(url,Range='bytes=200-')[0],416)
        self.assertEqual(self.call(url)[0],200)
    def test_desktop_ten_second_request(self):
        opts=s.DEFAULTS | dict(seconds=10,spark=True)
        payload=DATA|dict(prompt='船'*580,settings=opts,seed=2147483647)
        with patch.object(s,'render') as render,patch.object(s,'gpu_free',return_value=48*1024):
            code, data = self.call(RUN,payload)
            self.assertEqual(code,202)
            self.assertEqual(json.loads(data)['settings'],opts)
            self.assertEqual(s.arguments(opts),['896x512','250','25','16','7','3','on'])
            self.assertEqual(self.call(RUN,payload),(code,data))
            for _ in range(30):
                if render.called:break
                time.sleep(.01)
            render.assert_called_once()
            with s.guard:s.active=None

    def test_settings(self):
        opts=s.DEFAULTS | dict(width=512,height=896,steps=8,fps=12.5,seconds=4,spark=True)
        self.assertEqual(s.arguments(s.validate(DATA|dict(settings=opts))[3]),['512x896','50','12.5','8','7','3','on'])
        self.assertEqual(s.validate(DATA)[3],s.DEFAULTS)
        self.assertEqual(json.loads(self.call('/magi2/status')[1])['parameterVersion'],1)
        for changes in [dict(width=321),dict(width=1280,height=1280),dict(fps=17),
                        dict(steps=0),dict(seconds=True),dict(spark=1),dict(shift=0),
                        dict(audioShift=21),dict(out='x')]:
            self.assertEqual(self.call(RUN,DATA|dict(settings=opts|changes))[0],400)
        self.assertEqual(self.call(RUN,DATA|dict(settings=None))[0],400)

if __name__=='__main__':unittest.main()
