#!/usr/bin/env python3
"""Linux compatibility shim for audio.cpp CLI as invoked by Suifeng Studio V12 private (word list format).

The official Linux audio.cpp CUDA package ships only ``audiocpp_server`` (no
``audiocpp_cli``).  This script implements the CLI subset used by TelaDesktop
by starting a short-lived local ``audiocpp_server`` and forwarding the task to
``POST /v1/tasks/run``.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import signal
import socket
import struct
import subprocess
import sys
import time
from http.client import HTTPConnection
import uuid
from pathlib import Path
from typing import Any

TOOLS = Path(__file__).resolve().parents[1]
SERVER = str(TOOLS / "audio/cuda/audiocpp_server")
LOG = "/dev/null"
REQUIRED_RATE = 16000.0


def log(msg: str) -> None:
    try:
        with open(LOG, "a", encoding="utf-8") as fh:
            fh.write(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {msg}\n")
    except OSError:
        pass


def server_env() -> dict[str, str]:
    env = {k:v for k,v in os.environ.items() if k in ("PATH", "HOME", "LANG", "LC_ALL", "LD_LIBRARY_PATH", "CUDA_HOME", "CUDA_VISIBLE_DEVICES", "NVIDIA_VISIBLE_DEVICES")}
    base = str(TOOLS / "audio/cuda")
    lp = env.get("LD_LIBRARY_PATH", "")
    env["LD_LIBRARY_PATH"] = base if not lp else f"{base}:{lp}"
    return env


def parse_kv(items: list[str] | None) -> dict[str, str]:
    out: dict[str, str] = {}
    for item in items or []:
        if "=" in item:
            k, v = item.split("=", 1)
            out[k.strip()] = v.strip()
    return out


def coerce(value: Any) -> Any:
    if isinstance(value, str):
        low = value.strip().lower()
        if low in ("true", "false"):
            return low == "true"
        if low in ("null", "none"):
            return None
        try:
            return int(value)
        except ValueError:
            pass
        try:
            return float(value)
        except ValueError:
            pass
    return value


def coerce_dict(d: dict[str, str]) -> dict[str, Any]:
    return {k: coerce(v) for k, v in d.items()}


def pick_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def http_json(url: str, payload: dict | None = None, timeout: float = 30.0) -> dict:
    data = None if payload is None else json.dumps(payload, ensure_ascii=False).encode("utf-8")
    m = re.fullmatch(r"http://127[.]0[.]0[.]1:([1-9][0-9]{3,4})(/health|/v1/models|/v1/tasks/run)", url)
    if not m or not 1024 <= int(m[1]) <= 65535 or bool(data) != (m[2] == "/v1/tasks/run"):
        raise ValueError("invalid internal endpoint")
    local = HTTPConnection("127.0.0.1", int(m[1]), timeout=timeout)
    try:
        local.request("POST" if data else "GET", m[2], body=data, headers={"Content-Type":"application/json","Accept":"application/json"})
        response = local.getresponse()
        if response.status != 200:
            raise ValueError("audio service did not accept the request")
        body = response.read((64 << 20) + 1)
        if len(body) > 64 << 20:
            raise ValueError("oversized response")
        return json.loads(body)
    finally:
        local.close()


def infer_family(model_dir: str, family: str) -> str:
    if family:
        return family.strip()
    name = os.path.basename(os.path.normpath(model_dir)).lower()
    rules = (
        ("index_tts2", ("index", "tts")),
        ("qwen3_asr", ("qwen3-asr", "qwen3_asr")),
        ("qwen3_forced_aligner", ("forced", "align")),
        ("qwen3_tts", ("qwen3-tts", "qwen3_tts")),
        ("cosyvoice3", ("cosyvoice",)),
        ("f5_tts", ("f5-tts", "f5_tts")),
        ("voxcpm2", ("voxcpm",)),
    )
    for fam, keys in rules:
        if all(k in name for k in keys):
            return fam
    # Read GGUF metadata header as a fallback.
    try:
        for p in sorted(Path(model_dir).glob("*.gguf")):
            head = p.open("rb").read(256 * 1024)
            m = re.search(rb"audiocpp\.model_spec\.family(.{0,120})", head)
            if m:
                s = m.group(1).decode("utf-8", "replace")
                hit = re.search(r"[a-z0-9_]+", s)
                if hit:
                    return hit.group(0)
    except OSError:
        pass
    return ""


def wav_sample_rate(path: str) -> float:
    try:
        with open(path, "rb") as fh:
            head = fh.read(44)
        if head[:4] == b"RIFF" and head[8:12] == b"WAVE":
            off = 12
            while off + 8 <= len(head):
                cid = head[off:off + 4]
                size = struct.unpack("<I", head[off + 4:off + 8])[0]
                if cid == b"fmt " and off + 16 <= len(head):
                    return float(struct.unpack("<H", head[off + 12:off + 14])[0])
                off += 8 + size + (size % 2)
    except OSError:
        pass
    return REQUIRED_RATE


def run_version() -> int:
    r = subprocess.run([SERVER, "--version"], env=server_env(), capture_output=True, text=True)
    out = (r.stdout or "") + (r.stderr or "")
    sys.stdout.write(out)
    if r.returncode != 0 or "audio.cpp" not in out:
        sys.stderr.write(out or "audiocpp_server --version failed\n")
        return r.returncode or 1
    return 0


def run_list_devices() -> int:
    r = subprocess.run([SERVER, "--list-devices"], env=server_env(), capture_output=True, text=True)
    # Only stdout is the device table; ggml CUDA init messages go to stderr.
    sys.stdout.write(r.stdout or "")
    if r.returncode != 0:
        sys.stderr.write(r.stderr or "")
    return r.returncode


def load_result_words(result: dict) -> dict:
    words = result.get("words") or result.get("word_timestamps") or []
    sr = result.get("sample_rate") or REQUIRED_RATE
    return {"sample_rate": sr, "word_timestamps": words}


def start_server(*, model: str, family: str, task: str, backend: str,
                 session_opts: dict[str, str], model_id: str) -> tuple[subprocess.Popen, str, int]:
    port = pick_port()
    cmd = [
        SERVER, "--no-ui", "--host", "127.0.0.1", "--port", str(port),
        "--backend", backend or "cuda",
        "--model", model, "--family", family,
        "--model-id", model_id,
        "--task", task,
        "--busy-timeout-ms", "600000",
    ]
    for k, v in session_opts.items():
        cmd.extend(["--session-option", f"{k}={v}"])
    log("START " + " ".join(cmd))
    proc = subprocess.Popen(
        cmd, env=server_env(), stdout=subprocess.DEVNULL,
        stderr=open(LOG, "a", encoding="utf-8"), start_new_session=True,
    )
    base = f"http://127.0.0.1:{port}"
    deadline = time.time() + 90.0
    last_err: Any = None
    while time.time() < deadline:
        if proc.poll() is not None:
            raise RuntimeError(f"audiocpp_server 提前退出 code={proc.returncode}，详见 {LOG}")
        try:
            http_json(base + "/health", timeout=3.0)
            models = http_json(base + "/v1/models", timeout=5.0)
            entries = models.get("data") or []
            if entries:
                actual_id = str(entries[0].get("id") or model_id)
                return proc, base + "/v1/tasks/run", actual_id
        except Exception as exc:  # noqa: BLE001
            last_err = exc
        time.sleep(0.5)
    stop_server(proc)
    raise RuntimeError(f"audiocpp_server 启动超时 ({deadline}): {last_err}")


def stop_server(proc: subprocess.Popen) -> None:
    if proc.poll() is not None:
        return
    try:
        os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
    except OSError:
        try:
            proc.terminate()
        except OSError:
            pass
    try:
        proc.wait(timeout=8)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        except OSError:
            proc.kill()


def run_task(args: argparse.Namespace) -> int:
    task = args.task
    if task not in ("asr", "clon", "clone", "tts"):
        sys.stderr.write(f"不支持的 --task: {task}\n")
        return 2
    if not args.model:
        sys.stderr.write("缺少 --model\n")
        return 2
    family = infer_family(args.model, args.family)
    if not family:
        sys.stderr.write(f"无法从 {args.model} 推断 audio.cpp family，请显式传 --family\n")
        return 2

    req_opts = coerce_dict(parse_kv(args.request_option))
    sess_opts = parse_kv(args.session_option)
    model_id = f"tela_{task}_{uuid.uuid4().hex[:8]}"
    server_task = "asr" if task == "asr" else "clon"

    proc: subprocess.Popen | None = None
    try:
        proc, url, actual_id = start_server(
            model=args.model, family=family, task=server_task,
            backend=args.backend, session_opts=sess_opts, model_id=model_id,
        )
        request: dict[str, Any] = {"options": req_opts}
        if task == "asr":
            if args.audio:
                request["audio"] = str(Path(args.audio).resolve())
            if args.language and args.language != "auto":
                request["language"] = args.language
            if args.words_out:
                request["return_timestamps"] = True
                request.setdefault("options", {})["return_timestamps"] = True
        else:
            if args.text:
                request["text"] = args.text
            if args.voice_ref:
                request["voice_ref"] = str(Path(args.voice_ref).resolve())
            if args.language and args.language != "auto":
                request["language"] = args.language
            if args.reference_text:
                request["reference_text"] = args.reference_text
            if args.seed is not None:
                request["seed"] = int(args.seed)
            if args.text_chunk_size:
                request["text_chunk_size"] = int(args.text_chunk_size)
            if args.text_chunk_mode:
                request["text_chunk_mode"] = args.text_chunk_mode

        log(f"RUN model={actual_id} family={family} task={server_task} request_keys={list(request.keys())}")
        result = http_json(url, {"model": actual_id, "request": request}, timeout=3600.0)
        log(f"RESULT keys={list(result.keys())}")

        if task == "asr":
            if args.text_out:
                Path(args.text_out).parent.mkdir(parents=True, exist_ok=True)
                Path(args.text_out).write_text(str(result.get("text") or ""), encoding="utf-8")
            if args.words_out:
                Path(args.words_out).parent.mkdir(parents=True, exist_ok=True)
                Path(args.words_out).write_text(
                    json.dumps(load_result_words(result), ensure_ascii=False), encoding="utf-8"
                )
        else:
            audio_b64 = result.get("audio")
            if not audio_b64:
                sys.stderr.write("audio.cpp 未返回音频数据\n")
                return 1
            raw = base64.b64decode(audio_b64.split(",", 1)[-1])
            if args.out:
                Path(args.out).parent.mkdir(parents=True, exist_ok=True)
                Path(args.out).write_bytes(raw)
            else:
                sys.stdout.buffer.write(raw)
        return 0
    finally:
        if proc is not None:
            stop_server(proc)


def main() -> int:
    p = argparse.ArgumentParser(add_help=True)
    p.add_argument("--version", action="store_true")
    p.add_argument("--list-devices", action="store_true")
    p.add_argument("--task")
    p.add_argument("--family", default="")
    p.add_argument("--model", default="")
    p.add_argument("--backend", default="cuda")
    p.add_argument("--audio", default="")
    p.add_argument("--voice-ref", default="")
    p.add_argument("--voice-id", default="")
    p.add_argument("--text", default="")
    p.add_argument("--reference-text", default="")
    p.add_argument("--text-out", default="")
    p.add_argument("--words-out", default="")
    p.add_argument("--out", default="")
    p.add_argument("--out-format", default="pcm16")
    p.add_argument("--language", default="")
    p.add_argument("--seed", type=int, default=None)
    p.add_argument("--text-chunk-size", type=int, default=None)
    p.add_argument("--text-chunk-mode", default="")
    p.add_argument("--request-option", action="append", default=[])
    p.add_argument("--session-option", action="append", default=[])
    p.add_argument("--list-loaders",action="store_true")
    p.add_argument("--json",action="store_true")
    args = p.parse_args()
    if args.list_loaders:
        if not args.json:return 2
        # This adapter exposes only its checked v0.9.9 family; no other models.
        if not os.path.isfile(SERVER) or not os.access(SERVER,os.X_OK):return 1
        print(json.dumps({"loaders":{"index_tts2":{"tasks":{"clon":["offline"]}}}}))
        return 0

    if args.version:
        return run_version()
    if args.list_devices:
        return run_list_devices()
    return run_task(args)


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:  # noqa: BLE001
        log(type(exc).__name__)
        sys.stderr.write(f"audiocpp_cli: {type(exc).__name__}\n")
        raise SystemExit(1)
