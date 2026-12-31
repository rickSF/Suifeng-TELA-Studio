"""Single-use, private Breeze inference venv installer. CPython 3.10-3.12, Linux x86_64.

Fully offline when --wheelhouse is supplied. Otherwise fetch exactly the PyPI
files listed in the reviewed lock. Never invoke a setup.py, shell, or repository.
The parent must authenticate the whole layer before executing this script.
"""
import argparse
import concurrent.futures as cf
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tarfile
import threading
import time
from urllib.parse import urlparse
from urllib.request import build_opener, HTTPRedirectHandler, ProxyHandler
import venv

HERE = Path(__file__).resolve().parent
MAX_BYTES = 4_750_000_000
RESERVE = 18_000_000_000


def expect(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def read_lock(minor):
    target = f"cp3{minor}"
    raw = (HERE / f"lock-{target}.json").read_bytes()
    doc = json.loads(raw)
    expect(doc["target"] == target and doc["schema"] == 1, "lock")
    files = doc["files"]
    expect(40 <= len(files) <= 128, "lock_size")
    expect(len({f["name"] for f in files}) == len({f["filename"] for f in files}) == len(files), "dupes")
    for f in files:
        fn = f["filename"]
        u = urlparse(f["url"])
        expect(u.scheme == "https" and u.netloc == "files.pythonhosted.org" and not (u.query or u.fragment), "host")
        expect(u.path == "/packages/" + u.path[10:] and u.path.endswith("/" + fn), "url")
        expect(re.fullmatch(r"[a-zA-Z0-9_.+-]+", fn) and ".." not in fn, "filename")
        expect(fn.endswith(".whl") or fn == "sox-1.5.0.tar.gz", "filetype")
        expect(0 < f["size"] <= 1_500_000_000 and re.fullmatch("[a-f0-9]{64}", f["sha256"]), "digest")
    expect(sum(f["size"] for f in files) <= MAX_BYTES, "budget")
    return files


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *unused):
        raise RuntimeError("redirect")


def inspect_file(path, row):
    expect(path.resolve() == path and path.is_file() and path.stat().st_size == row["size"], "size")
    sha = hashlib.sha256()
    with path.open("rb") as f:
        for data in iter(lambda: f.read(4 << 20), b""):
            sha.update(data)
    expect(sha.hexdigest() == row["sha256"], "digest")


def install(a):
    env = a.root / "runtime" / "venv"
    expect(sys.flags.isolated and sys.dont_write_bytecode and sys.implementation.name == "cpython", "python")
    expect(sys.version_info[:2] in {(3, 10), (3, 11), (3, 12)}, "version")
    expect(sys.platform == "linux" and platform.machine() == "x86_64", "host")
    libc, version = platform.libc_ver()
    expect(libc == "glibc" and tuple(map(int, version.split(".")[:2])) >= (2, 28), "libc")
    files = read_lock(sys.version_info.minor)
    plan = dict(python=f"3.{sys.version_info.minor}", count=len(files), payload=sum(f["size"] for f in files),
                reserve=RESERVE, online=not a.wheelhouse)
    if a.plan:
        print(json.dumps(plan), flush=True)
        return
    expect(a.root.name == "breeze" and a.root.parent.name == "tools" and a.root.is_dir(), "root")
    expect(all(x.resolve() == x for x in (a.root, a.scratch)), "link")
    expect(a.scratch.parent.is_dir() and a.scratch.parent.stat().st_dev == a.root.stat().st_dev, "disk")
    expect(not (a.root / "runtime").exists() and not (a.root / "runtime").is_symlink(), "existing")
    expect(a.deadline > time.time() + 120 and a.deadline < time.time() + 5_401, "window")
    expect(shutil.disk_usage(a.root).free > RESERVE, "space")
    os.umask(0o077)
    a.scratch.mkdir(mode=0o700, exist_ok=False)
    abort = threading.Event()
    lock = threading.Lock()
    state = dict(plan, started=int(time.time()), completed=0, fetched=0, reserved=0)
    def update(**fields):
        state.update(fields)
        tmp = a.scratch / "status.tmp"
        tmp.write_text(json.dumps(dict(state, at=int(time.time()))), encoding="utf8")
        tmp.replace(a.scratch / "status.json")
    def remaining():
        left = int(a.deadline - time.time())
        expect(left > 0 and not abort.is_set(), "deadline")
        return left
    cache = a.wheelhouse or a.scratch
    def get(row):
        dest = cache / row["filename"]
        try:
            remaining()
            if not a.wheelhouse:
                with lock:
                    update(reserved=state["reserved"]+row["size"])
                opener = build_opener(ProxyHandler({}), NoRedirect())
                with opener.open(row["url"], timeout=min(30, remaining())) as source:
                    expect(source.status == 200 and source.geturl() == row["url"], "http")
                    expect(int(source.headers["Content-Length"]) == row["size"], "length")
                    left = row["size"]
                    with dest.open("xb") as f:
                        while left:
                            remaining()
                            block = source.read(min(2 << 20, left))
                            expect(block, "truncated")
                            left -= len(block)
                            f.write(block)
                            with lock:
                                state["fetched"] += len(block)
                                if not left or state["fetched"] - state.get("checkpoint", 0) >= (8 << 20):
                                    update(checkpoint=state["fetched"])
            inspect_file(dest, row)
            with lock:
                update(completed=state["completed"]+1)
        except Exception as exc:
            with lock:
                if not abort.is_set():
                    abort.set()
                    update(error=type(exc).__name__, failedPackage=row["name"])
            raise

    def call(args, **kwargs):
        child_env = {k: v for k, v in os.environ.items() if k in (
            "CUDA_VISIBLE_DEVICES", "NVIDIA_VISIBLE_DEVICES", "LD_LIBRARY_PATH")}
        child_env.update(PATH="/usr/bin:/bin", LANG="C.UTF-8", HOME=str(a.scratch),
                         HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1",
                         HF_HUB_DISABLE_TELEMETRY="1", TOKENIZERS_PARALLELISM="false",
                         TMPDIR=str(a.scratch), PIP_CONFIG_FILE=os.devnull)
        p = subprocess.run([str(env / "bin/python"), "-I", "-B", "-X", "utf8", *args],
                           env=child_env, cwd=a.root, timeout=remaining(), stdin=subprocess.DEVNULL,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **kwargs)
        expect(p.returncode == 0, "subprocess")

    try:
        update(stage="download" if not a.wheelhouse else "hash")
        with cf.ThreadPoolExecutor(5) as pool:
            list(pool.map(get, sorted(files, key=lambda f: -f["size"])))
        remaining()
        update(stage="venv")
        (a.root / "runtime").mkdir(mode=0o700)
        venv.EnvBuilder(with_pip=False, symlinks=False).create(env)
        py = f"python3.{sys.version_info.minor}"
        site = env / "lib" / py / "site-packages"
        expect(site.is_dir() and site.resolve() == site, "venv")
        update(stage="install")
        pip, = [f for f in files if f["name"] == "pip"]
        wheels = [str(cache / f["filename"]) for f in files if f["filename"].endswith(".whl")]
        # No PyPI resolution and no sdist builds. The CLI module in qwen-tts is not invoked.
        call(["-c", "import sys,runpy;sys.path.insert(0,sys.argv.pop(1));runpy.run_module('pip',run_name='__main__')",
              str(cache / pip["filename"]), "--isolated", "install", "--no-index", "--no-deps",
              "--disable-pip-version-check", "--no-compile", "--no-cache-dir", *wheels])
        # PyPI only provides 1.5.0 as source. Copy its Python package and license, never run setup.py.
        with tarfile.open(cache / "sox-1.5.0.tar.gz", "r:gz") as tar:
            (site / "sox").mkdir(mode=0o700)
            for t in tar:
                if re.fullmatch(r"sox-1\.5\.0/sox/[a-zA-Z0-9_]+\.py", t.name) or re.fullmatch(
                        r"sox-1\.5\.0/LICENSE(\.txt|\.md)?", t.name):
                    expect(t.isreg() and 0 < t.size < (1 << 20), "sox")
                    with (site / "sox" / Path(t.name).name).open("xb") as f:
                        f.write(tar.extractfile(t).read())
        update(stage="import")
        call(["-c", "from pathlib import Path;import sys;"
              "sys.path.insert(0,str(Path.cwd()));from web import tts_engine as t;"
              "t.ensure_model_registered();from models.fast_streaming import FastBreezeStreamingRuntime;"
              "from breeze_infer.runtime import load_runtime;from breeze_infer.templates import get_template;"
              "from qwen_tts import Qwen3TTSTokenizer;import torch,torchaudio,transformers;"
              "assert torch.__version__.split('+')[0]=='2.9.1' and torch.version.cuda=='12.8';"
              "assert transformers.__version__=='4.57.3'"])
        if not a.wheelhouse:
            for item in files:
                p = a.scratch / item["filename"]
                expect(p.is_file() and p.resolve() == p and p.stat().st_size == item["size"], "cache")
                p.unlink()
        update(stage="complete", ok=True)
    except Exception as exc:
        update(ok=False, error=type(exc).__name__)
        raise


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--root", type=Path, required=True)
    p.add_argument("--scratch", type=Path, required=True)
    p.add_argument("--deadline", type=int, required=True)
    p.add_argument("--plan", action="store_true")
    p.add_argument("--wheelhouse", type=Path)
    try:
        install(p.parse_args())
    except Exception as e:
        print(json.dumps({"ok": False, "stage": type(e).__name__}), flush=True)
        raise SystemExit(1)
