"""Read-only ChenYu paired POD layout gate. Run before saving an image."""
import hashlib
import json
import os
import sys
from collections import Counter
from pathlib import Path


def require(ok, label):
    if not ok:
        raise ValueError(label)


def check(app):
    require(app.parent == Path('/root') and app.name.startswith('suifeng-')
            and app.resolve(strict=True) == app, 'project outside /root')
    work = app / 'work'
    models = work / 'models'
    for directory in (work, models, models / 'refmods', work / 'outputs', work / 'data', work / 'projects'):
        require(directory.is_dir() and directory.resolve() == directory, 'workspace layout')
    for folder in ('web', 'bin', 'runtime', 'tools'):
        require((work / folder).resolve(strict=True).is_relative_to(app), 'external tools')
    packages = work / 'tools/breeze/runtime/venv/lib/python3.10/site-packages'
    shared = Path('/poddata/suifeng-studio/runtime-v12')
    libraries = 0
    for path in app.rglob('*'):
        if path.is_symlink() and not path.is_relative_to(models):
            target = path.resolve(strict=True)
            if path.is_relative_to(packages) and target.is_relative_to(shared):
                digest = target.parent.name
                require(target == shared / digest / path.name and target.is_file()
                        and os.path.ismount('/poddata') and len(digest) == 64,
                        'invalid shared library')
                checksum = hashlib.sha256()
                with target.open('rb') as source:
                    for block in iter(lambda: source.read(8 << 20), b''):
                        checksum.update(block)
                require(checksum.hexdigest() == digest, 'shared library checksum')
                libraries += 1
                continue
            require(target.is_relative_to(app) or target.is_relative_to('/usr'), 'external dependency')
    require(libraries in (0, 35), 'partial V12 runtime')
    hook = Path('/root/start.sh').read_text()
    require(hook.count(str(app / 'pod/service.py') + ' --paired-pod') == 1
            and '/opt/suifeng-' not in hook, 'startup hook')
    counts = Counter()
    manifests = [(app / 'pod/cloud-models.json', models, 27),
                 (work / 'tools/breeze/model-manifest.json', models / 'audio_models/tts/breeze-tts-2', 14)]
    seen = set()
    for manifest, folder, expected in manifests:
        rows = json.loads(manifest.read_bytes())['files']
        require(len(rows) == expected, 'model count')
        for row in rows:
            rel = Path(row['path'])
            require(not rel.is_absolute() and '..' not in rel.parts, 'model path')
            path = folder / rel
            require(path not in seen and path.parent.resolve() == path.parent, 'duplicate or redirected model')
            seen.add(path)
            target = path.resolve(strict=True)
            require(target.is_file() and target.stat().st_size == row['size'], 'model size')
            if path.is_symlink() and target.is_relative_to('/poddata'):
                counts['poddata'] += 1
            elif path.is_symlink() and target.is_relative_to('/chenyudata'):
                counts['chenyudata'] += 1
            else:
                counts['unshared'] += 1
    print(json.dumps(dict(counts), sort_keys=True))
    require(not counts['unshared'], 'model storage incomplete')
    for mount in ('poddata', 'chenyudata'):
        if counts[mount]:
            require(os.path.ismount('/' + mount), 'storage not mounted')


if __name__ == '__main__':
    check(Path(sys.argv[1]))
