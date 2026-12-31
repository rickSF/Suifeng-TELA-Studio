"""Opt-in Linux sidecar for one private Studio instance. No remote control surface."""
import asyncio
import functools
import http.client
import json
import os
import secrets
import signal
import socket
import sys
from pathlib import Path

from pair_core import (LOGIN_PATH, RUNDIR, SOCKET, Refused, Tickets, active_instance,
                       login, require, studio_cookie)
from pair_ipc import check_directory, handle_issue
from portal_core import PORTAL, service_request

ROOT = Path("/root/suifeng-v12-5ef260a/studio")
STUDIO = ("127.0.0.1", 8188)
GATE = ("127.0.0.1", 18189)


def runtime_env(secret):
    # Do not forward cloud, proxy, SSH or Jupyter variables to Rust.
    safe = ("HOME", "USER", "LANG", "LC_ALL", "PATH", "LD_LIBRARY_PATH", "CUDA_HOME",
            "CUDA_VISIBLE_DEVICES", "NVIDIA_VISIBLE_DEVICES", "NVIDIA_DRIVER_CAPABILITIES")
    env = {key: os.environ[key] for key in safe if key in os.environ}
    env.update(TELA_MODELS=str(ROOT / "models"), TELA_STUDIO_ROOT=str(ROOT), TELA_WEB_DIST=str(ROOT / "web"),
               TELA_WEB_LISTEN="127.0.0.1:8188", TELA_COMPUTE_INSTANCE="1",
               TELA_LOCAL_CLIENT="0", TELA_WEB_PASSWORD=secret)
    return env


def exchange(secret):
    conn = http.client.HTTPConnection(*STUDIO, timeout=4)
    try:
        conn.request("POST", LOGIN_PATH, json.dumps({"password": secret}).encode("ascii"),
                     {"Content-Type": "application/json", "Connection": "close"})
        resp = conn.getresponse()
        cookies = [v for k, v in resp.getheaders() if k.lower() == "set-cookie"]
        require(resp.getheader("Content-Type", "").split(";")[0] == "application/json", 503)
        return studio_cookie(resp.status, cookies, resp.read(1025))
    finally:
        conn.close()


def login_app(tickets, child, secret):
    from tornado import web

    class Login(web.RequestHandler):
        def set_default_headers(self):
            self.set_header("Cache-Control", "no-store")
            self.set_header("Referrer-Policy", "no-referrer")
            self.set_header("X-Content-Type-Options", "nosniff")

        def write_error(self, status_code, **kwargs):
            self.finish({"error": "PAIR_REJECTED"})

        async def post(self):
            try:
                req = self.request
                headers = req.headers
                require(req.remote_ip == "127.0.0.1" and child.returncode is None, 503)
                for name in ("Host", "Authorization", "Origin", "Content-Type"):
                    require(len(headers.get_list(name)) <= 1, 400)
                login(tickets, req.uri, req.host, headers.get("Origin", ""),
                      headers.get("Authorization", ""), headers.get("Content-Type", ""), req.body)
                cookie = await asyncio.to_thread(exchange, secret)
                require(child.returncode is None, 503)
                self.set_header("Set-Cookie", cookie)
                self.finish({"ok": True})
            except Refused as exc:
                self.send_error(exc.status)
            except Exception:
                self.send_error(503)

    class WebPortal(Login):
        async def post(self):
            try:
                require(child.returncode is None,503)
                state, bind = service_request(tickets.iid,self.request)
                if state is None:
                    reply, pending = tickets.portal.start()
                    self.set_header("Set-Cookie",pending)
                    self.finish(reply)
                    return
                cleared = tickets.portal.redeem(state,bind)
                cookie = await asyncio.to_thread(exchange,secret)
                require(child.returncode is None,503)
                self.add_header("Set-Cookie",cleared)
                self.add_header("Set-Cookie",cookie)
                self.finish({"ok":True})
            except Refused as exc:
                self.send_error(exc.status)
            except Exception:
                self.send_error(503)

    return web.Application([(LOGIN_PATH, Login),(PORTAL,WebPortal)], debug=False, log_function=lambda _: None)


async def main():
    from tornado.httpserver import HTTPServer
    iid = active_instance()
    os.umask(0o077)
    os.makedirs(RUNDIR, mode=0o700, exist_ok=True)
    check_directory()
    require(not os.path.lexists(SOCKET), 503)  # supervisor owns runtime directory cleanup
    binary = ROOT / "bin" / "tela-studio-web"
    require(binary.is_file() and os.access(binary, os.X_OK) and (ROOT / "web/index.html").is_file(), 503)
    for address in (STUDIO, GATE):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            probe.bind(address)
    stop = asyncio.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        asyncio.get_running_loop().add_signal_handler(sig, stop.set)
    secret = secrets.token_hex(32)
    tickets = Tickets(iid)
    child = await asyncio.create_subprocess_exec(
        str(binary), cwd=ROOT, env=runtime_env(secret),
        stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.DEVNULL,
        stderr=asyncio.subprocess.DEVNULL)
    listener = gate = None
    try:
        gate = HTTPServer(login_app(tickets, child, secret), xheaders=False,
                          max_body_size=1024, max_header_size=8192, body_timeout=5)
        gate.listen(GATE[1], address=GATE[0])
        listener = await asyncio.start_unix_server(
            functools.partial(handle_issue, tickets), path=SOCKET, limit=1024)
        os.chmod(SOCKET, 0o600)
        tasks = (asyncio.create_task(child.wait()), asyncio.create_task(stop.wait()))
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in tasks:
            if not task.done():
                task.cancel()
        require(stop.is_set(), 503)
    finally:
        if gate:
            gate.stop()
        if listener:
            listener.close()
            await listener.wait_closed()
            if os.path.lexists(SOCKET):
                os.unlink(SOCKET)
        if child.returncode is None:
            child.terminate()
            try:
                await asyncio.wait_for(child.wait(), 12)
            except asyncio.TimeoutError:
                child.kill()
                await child.wait()


if __name__ == "__main__":
    if sys.platform != "linux":
        sys.exit("Private Linux service only")
    try:
        asyncio.run(main())
    except Exception:
        sys.exit("Studio pairing unavailable")
