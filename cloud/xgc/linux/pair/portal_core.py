"""One trusted XGC Studio origin, one Jupyter origin. Never put an exchange credential into a page."""
import hashlib
import re
import secrets
import threading
import time
from pair_core import check_id, check_mime, host, parse, require

PORTAL = "/api/auth/portal"
FRAME = "/suifeng-pair/v1/portal"
AGE = 30
BIND = "__Host-sf-bind"
def cookie(value, age):
    return f"{BIND}={value}; Path=/; Max-Age={age}; Secure; HttpOnly; SameSite=Strict"

def challenge(value):
    require(isinstance(value,str) and re.fullmatch("[a-f0-9]{64}",value),401)
    return value

def service_request(iid, req):
    expected = host(iid,80)
    require(req.uri==PORTAL and req.remote_ip=="127.0.0.1" and req.host==expected)
    for name in ("Host","Authorization","Origin","Content-Type","Cookie"):
        require(len(req.headers.get_list(name))<=1,400)
    require(req.headers.get("Origin")=="https://"+expected and not req.headers.get("Authorization"))
    check_mime(req.headers.get("Content-Type",""))
    body=parse(req.body)
    if body=={"action":"begin"}:
        return None,None
    require(set(body)=={"action","challenge"} and body.get("action")=="complete",400)
    cookies=[s.strip().split("=",1)[1] for s in req.headers.get("Cookie","").split(";") if s.strip().startswith(BIND+"=")]
    require(len(cookies)==1,401)
    return challenge(body["challenge"]),challenge(cookies[0])

def frame_request(iid, req, verified_token):
    expected=host(iid,8888)
    require(req.uri==FRAME and req.host in (expected,expected+":443") and req.method in ("GET","POST"))
    for name in ("Host","Authorization","Origin","Cookie","Content-Type","X-XSRFToken"):
        require(len(req.headers.get_list(name))<=1,400)
    require(not req.headers.get("Authorization") and not verified_token)
    if req.method=="GET":
        require(not req.body and req.headers.get("Origin","") in ("","https://"+host(iid,80)))
        return None
    require(req.headers.get("Origin")=="https://"+expected)
    require(req.headers.get("X-XSRFToken"))
    check_mime(req.headers.get("Content-Type",""))
    data=parse(req.body)
    require(set(data)=={"challenge"},400)
    return challenge(data["challenge"])

class Portal:
    def __init__(self,iid,clock=time.monotonic):
        self.iid=check_id(iid)
        self.clock=clock
        self.live={}
        self.lock=threading.Lock()

    def clean(self):
        now=self.clock()
        self.live={k:v for k,v in self.live.items() if v[0]>now}

    def start(self):
        with self.lock:
            self.clean()
            require(len(self.live)<128,429)
            state=secrets.token_hex(32)
            bind=secrets.token_hex(32)
            self.live[state]=self.clock()+AGE,hashlib.sha256(bind.encode("ascii")).digest(),False
            return {"challenge":state,"expiresIn":AGE},cookie(bind,AGE)

    def approve(self,iid,state):
        require(iid==self.iid,401)
        with self.lock:
            self.clean()
            row=self.live.get(challenge(state))
            require(row and not row[2],401)
            self.live[state]=row[0],row[1],True
            return {"ok":True}

    def redeem(self,state,bind):
        with self.lock:
            self.clean()
            row=self.live.get(challenge(state))
            require(row and row[2] and secrets.compare_digest(row[1],hashlib.sha256(challenge(bind).encode("ascii")).digest()),401)
            del self.live[state]
            return cookie("",0)
