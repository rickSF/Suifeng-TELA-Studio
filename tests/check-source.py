"""Offline release-source checks. No model access, GPU, packaging or cloud calls."""
from pathlib import Path
from urllib.parse import urlparse
import argparse
import hashlib
import json
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]


def git(*args):
    return subprocess.check_output(["git", "-C", str(ROOT), *args]).decode("utf-8")


def require(condition, detail):
    if not condition:
        sys.exit("FAIL: " + detail)


def check(root, verify_history):
    def read(rel):
        return (root / rel).read_text(encoding="utf-8-sig")

    manifest = json.loads(read("configs/versions.json"))
    components = manifest["components"]
    for key, slug in (("telaStudio", "SmartRick/TelaStudio"),
                      ("telaEngine", "sfumato-ai/tela"),
                      ("telaDesktop", "mailzwj/TelaDesktop")):
        require(components[key]["upstream"] == "https://github.com/" + slug, key)
    legacy = components["telaDesktop"]
    require(legacy["role"] == "reference-only" and "artifact" not in legacy, "legacy GUI")
    base = components["telaStudio"]
    # This is an acceptance gate for a recorded build, not a pre-build generator.
    version = json.loads(read("package.json"))["version"]
    require(manifest["displayVersion"] == "V12" and
            version == manifest["releaseVersion"] == base["version"] ==
            manifest["customLayer"]["version"] == manifest["cloudRelease"]["release"] ==
            json.loads(read("src-tauri/tauri.conf.json"))["version"], "three-platform version")
    require(manifest["customLayer"]["cloudBuild"] == "v" + version, "cloud build ID")
    require(hashlib.sha256((root / "configs/cloud-models.json").read_bytes()).hexdigest() ==
            manifest["customLayer"]["modelSet"], "model manifest SHA-256")
    if (root / "configs/breeze-model.json").is_file() or "breezeModelSet" in manifest["customLayer"]:
        require(hashlib.sha256((root / "configs/breeze-model.json").read_bytes()).hexdigest() ==
                manifest["customLayer"].get("breezeModelSet"), "Breeze manifest SHA-256")
    artifacts = manifest["cloudRelease"]["artifacts"]
    require(set(artifacts) == {"xgc", "chenyu"} and
            artifacts["xgc"]["sha256"] != artifacts["chenyu"]["sha256"], "platform separation")
    require(all(re.fullmatch("[0-9a-f]{64}", value) for value in
                [base["sha256"]] + [entry[field] for entry in artifacts.values()
                                    for field in ("sha256", "webManifest")]), "build digests")
    if verify_history:
        require(git("rev-parse", "refs/tags/v" + version + "^{}").strip() == base["commit"],
                "tag must identify the tested application commit")
        require(not git("diff", "--name-only", base["commit"], "HEAD", "--",
                        "src", "src-tauri", "packages", "package.json",
                        "cloud/xgc", "cloud/chenyu", "cloud/web", "tools/breeze",
                        "configs/cloud-models.json", "configs/breeze-model.json"), "application drift from tag")
    for ref in (base["upstreamCommit"], base["commit"]):
        require(re.fullmatch("[0-9a-f]{40}", ref), "invalid Studio revision")
    if verify_history:
        for before, after in [(base["upstreamCommit"], base["commit"]), (base["commit"], "HEAD")]:
            git("merge-base", "--is-ancestor", before, after)
    config = json.loads(read("configs/default-studio-config.json"))
    require(not config["mcp"]["enabled"] and not config["mcp"]["token"], "MCP template")
    for key in ("customTelaBin", "comfyuiModelsDir", "platoKey"):
        require(not config.get(key), "nonportable setting " + key)
    kit = json.loads(read("configs/kit-config.json"))
    require("legacyDesktop" not in kit, "legacy launcher")
    urls = [kit["quarkUrl"]] + [item["url"] for item in kit["tutorials"]]
    for url in urls:
        parsed = urlparse(url)
        require(parsed.scheme == "https" and parsed.hostname and not parsed.username, "external URL")
    required = ["配音与字幕", "AI 导演 MV", "逐镜"]
    for path in ["使用说明.txt", "skills/tela-manju-bundle/SKILL.md"]:
        doc = read("packaging/windows/" + path)
        require(all(s in doc for s in required), path)
        require(manifest["releaseVersion"] in doc, "version in " + path)
    # Repository credits and runtime terms must stay discoverable after upstream merges.
    repos = [c["upstream"] for c in components.values()] + ["https://github.com/rickSF/Suifeng-TELA-Studio"]
    for name in ["README.md", "src/shared/constants/brand.ts", "NOTICE"]:
        text = read(name)
        for url in repos:
            require(url in text, "missing project link in " + name + " for " + url)
    require("Apache License" in read("LICENSE"), "Studio license")
    require("Business Source License" in read("THIRD_PARTY.md"), "engine license")
    tracked = git("ls-files", "-z").split("\0")
    for name in filter(None, tracked):
        require(name.split("/")[0].lower() not in {
            "node_modules", "models", "outputs", "projects", "data", "reports", "cache"
        }, name)
        require(Path(name).suffix.lower() not in {
            ".gguf", ".safetensors", ".ckpt", ".pth", ".pt", ".pem", ".key",
            ".exe", ".dll", ".zip", ".7z", ".pfx", ".mp4", ".wav", ".sqlite"
        }, name)
    print("PASS: source, upstream identities, portable defaults, documentation and tracked files")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--history", action="store_true", help="verify ancestry in a full clone")
    check(ROOT, parser.parse_args().history)
