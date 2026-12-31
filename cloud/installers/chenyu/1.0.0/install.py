"""Offline installer for immutable 1.0.0 ChenYu overlays. No HTTP or credential interfaces."""
from pathlib import Path, PurePosixPath
import argparse
import hashlib
import io
import json
import os
import re
import stat
import sys
import tarfile

HERE = Path(__file__).resolve().parent
TARGET = Path("/opt/suifeng-v1.0.0")
REVISION = "b207aa16a7907dfc9dd1ab6724ef4b4f8c4e297b"
MODEL_SET = "4fb34f180ccdfbf4f3ab5d59c94fc7eaaebe900f0753b38c6738c174681b1134"
ELF = "e204e9dd1036d6915efbee3049e557ca1961c17fa640fa431582e090ef318df5"
WEB = "fc1c00a74d4ff59461b3c3c364e82fcf3bac61468c8361f77ab437c858132897"
OVERLAYS = {
    "private": "b0df1a787381c2a8f6a958eb9a5d0151f8c40ef76aabf9a9b8962464d3ea70ab",
    "paired": "53b4e061c0dca842eb8098d8c0f915d6152ed12230f7a29c45fe30ad74d6cb9d",
}
ADAPTERS = {
    "audiocpp_cli.py": ("tools/audio/audiocpp_cli", "5e8d045f4dde36ab9fda3c0ea684f45e01e332fbe02ddeb4881ec917b44af131"),
    "llama-server.sh": ("tools/llama/llama-server", "07427720c0d065ce339923dea3be63d8138c09e319c53bf26ad16733b52659e8"),
}
GUIDES = {
    "SKILL.md": "7955af06f62297e31d22202602781130dcb7171328191882c6b71fca31c614a4",
    "references/ref-en.txt": "cb659e9b339acb4e75a75166b1043bd053c6dbb01c845fa3b49b32e02aed003e",
    "references/base-en.txt": "6d95d713e1e61aa953b60f51d0184c3504752f38741d02470652a3c14ab48130",
}

def require(ok, stage):
    if not ok:
        raise ValueError(stage)

def sha(blob):
    return hashlib.sha256(blob).hexdigest()

def relative(name):
    p = PurePosixPath(name)
    require(p.parts and not p.is_absolute() and p.as_posix() == name and ".." not in p.parts
            and not any(c in name for c in ("\\", "\0", ":", "\n", "\r")), "unsafe_path")
    return name

def same_target(p):
    return p.is_absolute() and p.resolve(strict=True) == p and not p.is_symlink()

def verified_payload(path, role):
    require(role in OVERLAYS and same_target(path) and path.is_file() and path.stat().st_size < 8 << 20, "overlay_path")
    blob = path.read_bytes()
    require(sha(blob) == OVERLAYS[role], "overlay_digest")
    result = {}
    with tarfile.open(fileobj=io.BytesIO(blob),mode="r:gz") as f:
        for e in f:
            name = relative(e.name)
            require(e.isreg() and name not in result and 0 < e.size <= 8 << 20, "overlay_member")
            result[name] = f.extractfile(e).read()
    rows = result["pod/production.sha256"].decode("ascii").splitlines()
    require(len(rows) + 1 == len(result) == (31 if role == "paired" else 27), "file_counts")
    require({r[66:]:r[:64] for r in rows} == {n:sha(b) for n,b in result.items() if n != "pod/production.sha256"}, "manifest")
    info = json.loads(result["pod/release.json"])
    require(info["version"]=="1.0.0" and info["buildId"]=="v1.0.0" and info["revision"]==REVISION
            and info["privateOnly"] and not info["eligibleForRelease"]
            and info["nativePortal"] == (role == "paired"), "identity")
    require(info["modelSet"]==MODEL_SET==sha(result["pod/cloud-models.json"]), "model_set")
    require(info["binary"]==ELF==sha(result["bin/tela-studio-web"]), "server")
    web = sorted(n for n in result if n.startswith("web/"))
    listing = "".join(f"{sha(result[n])}  {n[4:]}\n" for n in web).encode()
    require(len(web)==11 and sha(listing)==WEB==info["webManifest"], "web")
    for name,(dest,want) in ADAPTERS.items():
        p = HERE/name
        require(same_target(p) and p.is_file(), "adapter_path")
        code = p.read_bytes()
        require(sha(code)==want and dest not in result, "adapter")
        result[dest] = code
    return result

def file_id(p):
    s = p.stat()
    require(stat.S_ISREG(s.st_mode), "regular_file")
    return (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns)

def verify_file(p, roots, expected, size=None):
    actual = p.resolve(strict=True)
    require(any(actual.is_relative_to(root) for root in roots), "source_outside_roots")
    original = file_id(actual)
    require(size is None or original[2]==size, "size")
    h = hashlib.sha256()
    with actual.open("rb") as f:
        for data in iter(lambda:f.read(8<<20), b""):
            h.update(data)
    require(h.hexdigest()==expected and original==file_id(actual) and actual==p.resolve(strict=True), "source_digest")
    return actual,original

def check_dependencies(package, runtime, roots, guide):
    require(all(same_target(p) and p.is_dir() and p!=Path(p.anchor) for p in [runtime,guide,*roots]), "dependency_roots")
    require(roots and len(set(roots))==len(roots), "models_roots")
    links = {}
    records = json.loads(package["pod/runtime.json"])
    require(len(records)==753, "runtime_count")
    for name,digest in records.items():
        require(relative(name).startswith(("tools/audio/cuda/","tools/compat/","tools/llama/","runtime/tela/")), "dependency_kind")
        src,id_now = verify_file(runtime/name,[runtime],digest)
        links[name] = (src,id_now)
    for name in ("tools/llama/llama-server.bin","runtime/tela/bin/tela","tools/audio/cuda/audiocpp_server"):
        require(name in links and os.access(links[name][0],os.X_OK), "runtime_executable")
    # The runtime manifest lists regular files. Preserve the *names* of sibling
    # soname links only when their resolved target was verified above.
    approved = {p:ident for p,ident in links.values()}
    for group in ("tools/llama","tools/compat","tools/audio/cuda","runtime/tela"):
        home = runtime/group
        require(same_target(home) and home.is_dir(), "runtime_dir")
        for folder,dirs,names in os.walk(home,followlinks=False):
            for name in names:
                path = Path(folder)/name
                rel = path.relative_to(runtime).as_posix()
                if path.is_symlink() and rel not in package and rel not in links:
                    resolved = path.resolve(strict=True)
                    if resolved in approved and resolved.is_relative_to(home):
                        links[relative(rel)] = (resolved,approved[resolved])
    for rel,want in GUIDES.items():
        links["work/skills/h3-prompt-writing/"+rel] = verify_file(guide/rel,[guide],want)
    rows = json.loads(package["pod/cloud-models.json"])["files"]
    require(len({r["path"] for r in rows})==len(rows)==27, "model_count")
    for r in rows:
        name = relative(r["path"])
        require(not name.startswith("refmods/"), "private_cards")
        matches = {root/name for root in roots if os.path.lexists(root/name)}
        require(len(matches)==1, "missing_or_ambiguous_model")
        links["work/models/"+name] = verify_file(matches.pop(),roots,r["sha256"],r["size"])
    return links

def install(package, links):
    require(sys.platform=="linux" and same_target(TARGET.parent) and not os.path.lexists(TARGET), "target_exists_or_not_linux")
    require(not set(links).intersection(package), "conflict")
    os.umask(0o077)
    TARGET.mkdir(mode=0o700)
    require(same_target(TARGET), "target")
    for rel in ("work/projects","work/outputs","work/data","work/models/refmods"):
        (TARGET/rel).mkdir(parents=True,mode=0o700)
    for name,b in package.items():
        dest = TARGET/relative(name)
        dest.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
        require(same_target(dest.parent), "write_path")
        with dest.open("xb") as stream:
            stream.write(b)
        if name in ("start-compute.sh","bin/tela-studio-web","tools/llama/llama-server","tools/audio/audiocpp_cli"):
            dest.chmod(0o700)
        require(dest.read_bytes()==b, "written_file")
    for name,(target,ident) in sorted(links.items()):
        dest = TARGET/relative(name)
        dest.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
        require(same_target(dest.parent) and same_target(target) and ident==file_id(target), "link_target")
        dest.symlink_to(target)
    for name in ("bin","web","runtime","tools"):
        require(same_target(TARGET/name), "link_root")
        (TARGET/"work"/name).symlink_to(TARGET/name)
    require(same_target(TARGET/"work/models/refmods"), "cards")

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("overlay",type=Path)
    parser.add_argument("--role",choices=tuple(OVERLAYS),required=True)
    parser.add_argument("--runtime",type=Path)
    parser.add_argument("--models",action="append",type=Path)
    parser.add_argument("--guide",type=Path)
    parser.add_argument("--install-new",action="store_true")
    a=parser.parse_args()
    package = verified_payload(a.overlay,a.role)
    full=bool(a.models or a.runtime or a.guide or a.install_new)
    if full:
        require(a.models and a.runtime and a.guide, "incomplete_parameters")
        deps=check_dependencies(package,a.runtime,a.models,a.guide)
        if a.install_new:
            install(package,deps)
    print(json.dumps(dict(verified=True,role=a.role,packageSha256=OVERLAYS[a.role],version="1.0.0",
                          dependenciesVerified=full,written=a.install_new,launched=False,portalVerified=False)))
if __name__=="__main__":
    try:
        main()
    except Exception as exc:
        label=str(exc)
        print(json.dumps(dict(verified=False,reason=label if re.fullmatch("[a-z_]{1,36}",label) else type(exc).__name__)))
        raise SystemExit(1) from None
