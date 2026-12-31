"""Standalone two-process loopback test. No cloud API, real credentials or model calls.
Usage: python tests/compute-switch.py path/to/tela-studio-web [--video sample.mp4]
"""
import argparse
from contextlib import ExitStack
import hashlib
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import tempfile
import time
import urllib.request
from urllib.error import HTTPError
from uuid import uuid4

opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def request(url, data=None, origin=None, expected=200):
    headers = {"Content-Type": "application/json"}
    if origin:
        headers["Origin"] = origin
    body = None if data is None else json.dumps(data).encode()
    try:
        resp = opener.open(urllib.request.Request(url, data=body, headers=headers), timeout=65)
    except HTTPError as e:
        resp = e
    with resp:
        assert resp.status == expected, (resp.status, expected)
        return json.load(resp) if expected in (200, 202) else None


def run(stack, binary, path, password=None):
    path.mkdir()
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        addr = "127.0.0.1:%d" % sock.getsockname()[1]
    env = dict(os.environ, TELA_WEB_LISTEN=addr, TELA_STUDIO_ROOT=str(path),
               TELA_LOCAL_CLIENT="0" if password else "1", TELA_WEB_PASSWORD=password or "",
               TELA_WEB_TOKEN="", TELA_COMPUTE_INSTANCE="1" if password else "0",
               TELA_MODELS="", TELA_WEB_DIST=str(path / "empty"))
    proc = stack.enter_context(subprocess.Popen([binary], env=env, cwd=path,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                               creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)))
    stack.callback(proc.terminate)
    base = "http://" + addr
    for _ in range(80):
        if proc.poll() is not None:
            raise RuntimeError("server exited early")
        try:
            request(base + "/api/auth/status")
            return base
        except OSError:
            time.sleep(.1)
    raise RuntimeError("server startup timed out")


def exercise(local, remote, password, left, right, video):
    def control(action="status", expected=200, **payload):
        return request(local + "/api/local-compute", {"action": action, "payload": payload},
                       local, expected)

    def invoke(base, cmd, **args):
        return request(base + "/api/invoke/" + cmd, args, local)

    request(remote + "/api/health", expected=401)
    request(remote + "/api/compute/project/example", expected=401)
    request(remote + "/api/runtime-state", expected=401)
    request(local + "/api/local-compute", {}, "https://example.invalid", 403)
    control("connect", 400, endpoint="http://example.invalid", password="wrong")
    control("connect", 400, endpoint=local, password="wrong")
    control("connect", 400, endpoint=remote, password="wrong")
    assert control() is None
    p = invoke(local, "create_project", title="Loopback")
    source = "outputs/clip.mp4"
    data = video.read_bytes() if video else b"opaque media bytes for a copy-only fixture"
    (left / source).write_bytes(data)
    p["shared"]["videos"] = [dict(id="asset_1", slotIndex=1, alias="Boat", kind="video", relPath=source)]
    p = invoke(local, "save_project", project=p)
    private = left / "projects" / p["id"] / "unreferenced.txt"
    private.write_text("Unrelated file", encoding="utf8")
    before = (private.parent / "project.json").read_bytes()
    result = control("connect", endpoint=remote, password=password, projectId=p["id"])
    first = control()
    assert password not in json.dumps(first)
    base = first["base"]
    key = base.split("/")[-1]
    cloud = invoke(base, "get_project", projectId=result["projectId"])
    assert cloud["id"] != p["id"]
    assert (right / cloud["shared"]["videos"][0]["relPath"]).read_bytes() == data
    assert not (right / "projects" / cloud["id"] / private.name).exists()
    cloud["title"] = "Edited copy"
    invoke(base, "save_project", project=cloud)
    url = base + "/api/invoke/list_projects?async=1&request_id=" + str(uuid4())
    task = request(url, {}, local, 202)["taskId"]
    assert task == request(url, {}, local, 202)["taskId"]
    control("disconnect", 400, key=key, projectId="missing_project")
    assert control() == first
    local_id = control("disconnect", key=key, projectId=cloud["id"])["projectId"]
    assert control() is None
    request(base + "/api/runtime-state", expected=401)
    assert (private.parent / "project.json").read_bytes() == before
    copy = invoke(local, "get_project", projectId=local_id)
    assert copy["title"] == "Edited copy" and local_id not in (p["id"], cloud["id"])
    assert (left / copy["shared"]["videos"][0]["relPath"]).read_bytes() == data
    again = control("connect", endpoint=remote, password=password)
    assert again["workspace"] == first["workspace"] and again["base"] != base
    assert request(again["base"] + "/api/tasks/" + task)["status"] == "succeeded"
    assert len(request(again["base"] + "/api/compute/info")["recent"]) == 1
    key = again["base"].split("/")[-1]
    control("disconnect", key=key)
    print("PASS authentication, replay, session revocation, recovery, two-way project copy",
          hashlib.sha256(data).hexdigest()[:12])


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("binary", type=Path)
    parser.add_argument("--video", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
        left, right = Path(tmp) / "local", Path(tmp) / "instance"
        secret = secrets.token_urlsafe(32)
        binary = args.binary.resolve()
        local = run(stack, binary, left)
        remote = run(stack, binary, right, secret)
        exercise(local, remote, secret, left, right, args.video)
