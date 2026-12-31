"""suifeng-pair/1. Pure decisions only. Never call a platform or run a command."""
import hashlib
import json
import os
import re
import secrets
import threading
import time

VERSION = "suifeng-pair/1"
TTL = 90
PREFIX = {"desktop": "sfd1.", "web": "sfw1."}
CODE_PATH = "/suifeng-pair/v1/code"
WEB_PATH = "/suifeng-pair/v1/web"
LOGIN_PATH = "/api/auth/login"
RUNDIR = "/dev/shm/suifeng-studio"
SOCKET = RUNDIR + "/issue.sock"
TOKEN = r"[A-Za-z0-9._~-]{32,256}"
COOKIE = r"tela_session=([a-zA-Z0-9]{48}); HttpOnly; SameSite=Lax; Path=/; Max-Age=604800"


class Refused(Exception):
    """Fixed status only. No payloads or internal exceptions in messages."""
    def __init__(self, status=403):
        super().__init__(status)
        self.status = status


def require(ok, status=403):
    if not ok:
        raise Refused(status)


def check_id(iid):
    require(isinstance(iid, str) and re.fullmatch("[a-z0-9]{8,32}", iid))
    return iid


def active_instance():
    require(os.environ.get("SUIFENG_PAIR_V1") == "verified-single-user")
    return check_id(os.environ.get("XGC_INSTANCE_ID"))


def host(iid, port):
    require(port in (80, 8888))
    return f"{check_id(iid)}-{port}.container.x-gpu.com"


def validate_jupyter_url(iid, url):
    base = "https://" + host(iid, 8888)
    require(isinstance(url, str) and url in {
        base + p + s for p in ("", ":443") for s in ("", "/", "/lab", "/tree", "/lab/", "/tree/")
    })
    return base + CODE_PATH


def _object(items):
    obj = dict(items)
    require(len(obj) == len(items), 400)
    return obj


def parse(raw):
    require(isinstance(raw, bytes) and 0 < len(raw) <= 1024, 400)
    try:
        data = json.loads(raw.decode("utf-8"), object_pairs_hook=_object)
    except (ValueError, RecursionError):
        raise Refused(400) from None
    require(type(data) is dict, 400)
    return data


def check_mime(mime):
    require(re.fullmatch(r"application/json(?:; *charset=utf-8)?", mime.lower()), 415)


def desktop_body(iid):
    return {"protocol": VERSION, "instanceId": check_id(iid), "audience": "desktop"}


def desktop_request(iid, uri, mime, authorization, origin, cookie, referer,
                    authenticated_by_token, raw):
    require(uri == CODE_PATH and authenticated_by_token is True)
    require(not origin and not cookie and not referer and
            re.fullmatch("token " + TOKEN, authorization))
    check_mime(mime)
    require(parse(raw) == desktop_body(iid), 400)


def web_request(iid, uri, method, origin, authorization, xsrf_checked):
    require(uri == WEB_PATH and method in ("GET", "POST") and not authorization)
    if method == "POST":
        require(origin == "https://" + host(iid, 8888) and xsrf_checked is True)


def check_code(audience, code):
    require(isinstance(audience, str) and audience in PREFIX and
            isinstance(code, str) and re.fullmatch(re.escape(PREFIX[audience]) + "[a-f0-9]{64}", code), 401)
    return code


def checked_response(iid, audience, raw):
    obj = parse(raw)
    code = check_code(audience, obj.get("code"))
    require(type(obj.get("expiresIn")) is int and obj == {
        "protocol": VERSION, "instanceId": check_id(iid), "audience": audience,
        "code": code, "expiresIn": TTL,
    }, 503)
    return obj


class Tickets:
    """One active ticket per audience per single-user instance. One broker process."""
    def __init__(self, iid, clock=time.monotonic):
        from portal_core import Portal
        self.portal = Portal(iid, clock)
        self.iid = check_id(iid)
        self.clock = clock
        self.live = {}
        self.last = {}
        self.lock = threading.Lock()

    @staticmethod
    def digest(code):
        return hashlib.sha256(code.encode("ascii")).digest()

    def issue(self, iid, audience):
        require(iid == self.iid and isinstance(audience, str) and audience in PREFIX)
        with self.lock:
            now = self.clock()
            require(now - self.last.get(audience, float("-inf")) >= 2, 429)
            code = PREFIX[audience] + secrets.token_hex(32)
            self.live[audience] = self.digest(code), now + TTL
            self.last[audience] = now
        return {"protocol": VERSION, "audience": audience, "instanceId": iid,
                "code": code, "expiresIn": TTL}

    def consume(self, audience, code):
        check_code(audience, code)
        with self.lock:
            current = self.live.get(audience)
            require(current is not None, 401)
            if self.clock() >= current[1]:
                del self.live[audience]
                raise Refused(401)
            require(secrets.compare_digest(current[0], self.digest(code)), 401)
            del self.live[audience]  # burn before any upstream request, even on timeout


def login(tickets, uri, request_host, origin, authorization, mime, raw):
    expected = host(tickets.iid, 80)
    require(uri == LOGIN_PATH and request_host == expected and not authorization)
    require(origin in ("", "https://" + expected))
    check_mime(mime)
    body = parse(raw)
    require(set(body) == {"password"}, 400)
    tickets.consume("web" if origin else "desktop", body["password"])


def studio_cookie(status, cookies, raw):
    require(status == 200 and len(cookies) == 1, 503)
    match = re.fullmatch(COOKIE, cookies[0])
    data = parse(raw)
    require(match and set(data) == {"ok"} and data["ok"] is True, 503)
    return cookies[0] + "; Secure"
