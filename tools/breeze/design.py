"""Studio's single-shot, offline voice design worker, embedded by the Rust launcher.

Run only via the trusted Breeze venv, from its installation root, using
python -I -B -X utf8 -c <embedded worker>. No reference audio or server.
"""
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import wave


# Pin all loader configuration, including both tokenizer configs and the shard map.
# Only the three safetensors carry tensor payloads. Never import from a model folder.
CONFIGS = {
    "config.json": "57849eb756ca1602efe89afcc5c70379dd127f8deeb9f655204d4340190ea929",
    "generation_config.json": "2ef3f2c0ab8d9ad241059138a795433c5410fd9954efb9625674ecd2a9529434",
    "model.safetensors.index.json": "19977e3d96bb502ed3165b48adff094f6bd71ec3d349940d1a3ba6a0060bd5e3",
    "special_tokens_map.json": "194f265bb588d142a16f27d9576104eb3dab3d7ba9961541d2d6e3d5e77e6470",
    "tokenizer_config.json": "2c084fd6725c2284e8aa6da095a8d036d48fe79665595bfcd50371821b620e44",
    "tokenizer.json": "d3ec9ac3eb2392389b9f5112e85d8b43316494addb587ba7b7a9d61eac23af96",
    "audio_tokenizer/config.json": "ee65bb901c876664ab8707c487157aa1a6ee57c65969b28fb5ec9dc211e68167",
    "audio_tokenizer/configuration.json": "6bc26d64eb5024b4d1dab5a52371958b429256d6c9d59787f1f5294a54e0cebd",
    "audio_tokenizer/preprocessor_config.json": "fcb3805e597e786d4067706e602f6688524640f8d3396790e2e09b5942fcbdfb",
}
TENSORS = {
    "model-00001-of-00002.safetensors": 4961989890,
    "model-00002-of-00002.safetensors": 2004567152,
    "audio_tokenizer/model.safetensors": 682293092,
}


def check_weights(folder):
    if not folder.is_absolute():
        raise ValueError
    permitted = set(CONFIGS) | set(TENSORS) | {"audio_tokenizer"}
    for base in (folder, folder / "audio_tokenizer"):
        for item in base.iterdir():
            if item.relative_to(folder).as_posix() not in permitted and item.name not in {
                ".cache", ".git", ".gitattributes", "README.md", "LICENSE", "LICENSE.txt",
                "desktop.ini", ".DS_Store", "Thumbs.db", "NOTICE",
            }:
                # Reject extra model formats, adapters, alternate configs and loader code.
                raise ValueError
    for name, expected in {**CONFIGS, **TENSORS}.items():
        item = folder / name
        if not item.is_file() or "plato_keys" in {s.casefold() for s in item.resolve().parts}:
            raise ValueError
        if name in TENSORS:
            if item.stat().st_size != expected:
                raise ValueError
        else:
            if item.stat().st_size > 34_000_000:
                raise ValueError
            with item.open("rb") as source:
                digest = hashlib.sha256()
                for block in iter(lambda: source.read(1 << 20), b""):
                    digest.update(block)
                if digest.hexdigest() != expected:
                    raise ValueError


def offline(event, args):
    if event in {"socket.connect", "socket.getaddrinfo", "socket.sendto"}:
        raise PermissionError("offline")


def load_engine():
    root = Path.cwd().resolve()
    script = root / "web" / "tts_engine.py"
    if not script.resolve().is_relative_to(root):
        raise ValueError
    spec = importlib.util.spec_from_file_location("studio_breeze_engine", script)
    engine = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(engine)
    return engine


def valid_wav(result):
    if result.get("mode") != "voice_design" or result.get("sample_rate") != 24000:
        return False
    data = result["wav"]
    with wave.open(io.BytesIO(data), "rb") as wav:
        count = wav.getnframes()
        if (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) != (1, 2, 24000):
            return False
        if not 2400 <= count <= 24000 * 180:
            return False
        pcm = wav.readframes(count)
        return len(pcm) == count * 2 and any(pcm)


def main():
    if not sys.flags.isolated or not sys.flags.utf8_mode:
        return 12
    sys.addaudithook(offline)
    try:
        job = json.loads(sys.stdin.buffer.read(65536))
        if set(job) != {"model", "text", "instruction", "seed", "output"}:
            return 11
        if not (type(job["seed"]) is int and 0 <= job["seed"] <= 0xFFFFFFFF):
            return 11
        if not (0 < len(job["text"].strip()) <= 200 and 0 < len(job["instruction"].strip()) <= 500):
            return 11
        output = Path(job["output"])
        if not output.is_absolute() or output.name != "voice.wav":
            return 17
        check_weights(Path(job["model"]))
    except Exception:
        return 11
    try:
        engine = load_engine()
    except Exception:
        return 12
    stage = 15
    try:
        engine.load_model(model_dir=job["model"], fast=False)
        stage = 16
        result = engine.synthesize(job["text"], instruction=job["instruction"], seed=job["seed"])
        if not valid_wav(result):
            return 16
    except Exception as exc:
        # Expose only a stable exit code. Engine exceptions may include user prompts and paths.
        msg = str(exc).lower()
        if "out of memory" in msg or "显存只有" in msg:
            return 14
        if "没检测到可用" in msg or "cuda driver" in msg:
            return 13
        if isinstance(exc, ImportError) or "no module named" in msg:
            return 12
        return stage
    try:
        with output.open("xb") as wav:
            wav.write(result["wav"])
    except OSError:
        return 17
    return 0


if __name__ == "__main__":
    sys.exit(main())
