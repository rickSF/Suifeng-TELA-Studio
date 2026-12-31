#!/usr/bin/env python3
"""Read-only V12 manifest comparison for Linux/Windows. Stdlib only. JSON to stdout.

Pass --root for each models directory, in application lookup order. Each
candidate with a matching relative path must match the pinned Windows set.
No downloads, edits, absolute path output or recursive library enumeration.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import sys


PLAN_SHA = '19ed17227d7f89981e29b41dd0181b18698026659c74ed033a989ff3db5495a4'
FULL_SHA = '72eabcf9256bc3a3ac1cba05129df48be0a8e901ab82bbcb7a625414e6b75720'
CLOUD_SHA = '4fb34f180ccdfbf4f3ab5d59c94fc7eaaebe900f0753b38c6738c174681b1134'
SPLIT = re.compile(r'(?i)^(.+)-(\d{5})-of-(\d{5})\.gguf$')


def load_manifest(path, sizes_only):
    raw=Path(path).read_bytes()
    digest=hashlib.sha256(raw).hexdigest()
    if digest not in (FULL_SHA,CLOUD_SHA) and not (sizes_only and digest==PLAN_SHA):
        raise ValueError('unexpected_manifest_digest')
    data=json.loads(raw.decode('utf-8-sig'))
    files=data['files']
    if data['schema']!=1 or len(files)!=data['count'] or sum(f['size'] for f in files)!=data['size']:
        raise ValueError('manifest_counts')
    seen=set()
    groups={}
    for expected in files:
        name=expected['path']
        posix=PurePosixPath(name)
        if not re.fullmatch(r'[a-zA-Z0-9_./-]+',name) or posix.is_absolute() or '..' in posix.parts or name!=posix.as_posix():
            raise ValueError('unsafe_path')
        if name.casefold() in seen or type(expected['size']) is not int or expected['size']<=0:
            raise ValueError('manifest_entry')
        seen.add(name.casefold())
        if not sizes_only and not re.fullmatch('[0-9a-f]{64}',expected.get('sha256','')):
            raise ValueError('missing_digest')
        shard=SPLIT.fullmatch(name)
        if shard:
            prefix,index,total=shard.groups()
            groups.setdefault(prefix,[]).append((int(index),int(total)))
    for shards in groups.values():
        total=shards[0][1]
        if total<=0 or sorted(shards)!=[(i,total) for i in range(1,total+1)]:
            raise ValueError('incomplete_split_manifest')
    return files,digest


def signature(m):
    return (m.st_dev,m.st_ino,m.st_mode,m.st_size,m.st_mtime_ns)


def inspect(path,expected,sizes_only,buf):
    try:
        info=path.lstat()
    except FileNotFoundError:
        return None
    except OSError:
        return {'status':'unreadable'}
    link=stat.S_ISLNK(info.st_mode)
    row={'link':link}
    try:
        before=path.stat()  # follow provider-level deduplication links
        if not stat.S_ISREG(before.st_mode):
            return dict(row,status='not_regular')
        if before.st_size!=expected['size']:
            return dict(row,status='wrong_size',actualSize=before.st_size)
        if sizes_only:
            return dict(row,status='size_only')
        h=hashlib.sha256()
        with path.open('rb',buffering=0) as src:
            if signature(os.fstat(src.fileno()))!=signature(before):
                return dict(row,status='changed')
            count=0
            while True:
                n=src.readinto(buf)
                if not n:
                    break
                h.update(buf[:n])
                count+=n
                if count>before.st_size:
                    return dict(row,status='changed')
            if count!=before.st_size or signature(os.fstat(src.fileno()))!=signature(before):
                return dict(row,status='changed')
        if signature(path.stat())!=signature(before) or signature(path.lstat())!=signature(info):
            return dict(row,status='changed')
        return dict(row,status='verified' if h.hexdigest()==expected['sha256'] else 'wrong_sha256')
    except FileNotFoundError:
        return dict(row,status='broken_link' if link else 'changed')
    except OSError:
        return dict(row,status='unreadable_link' if link else 'unreadable')


def inventory(roots,files):
    # Only immediate files in declared public-weight directories. Never walk
    # user voice libraries, arbitrary symlinks, reference cards or projects.
    listed={x['path'] for x in files}
    parents=sorted({str(PurePosixPath(p).parent) for p in listed})
    extra=[]
    errors=[]
    for i,root in enumerate(roots,1):
        for parent in parents:
            try:
                with os.scandir(root/parent) as entries:
                    for item in entries:
                        rel=parent+'/'+item.name
                        if rel in listed or not item.name.lower().endswith(('.gguf','.safetensors')):
                            continue
                        # Legacy Qwen4 models and other versions may shadow a matching file.
                        # Keep unreviewed filenames private. Only report public aliases.
                        public_alias=(parent=='llm' and re.fullmatch(
                            r'(?i)(Qwen4-35B-A3B-UD-IQ3_XXS-[0-9]{5}-of-[0-9]{5}|mmproj-BF16)\.gguf',item.name))
                        extra.append(dict(root=i,path=rel if public_alias else parent+'/<other-weight>',
                                          splitGGUF=bool(SPLIT.fullmatch(item.name))))
            except FileNotFoundError:
                continue
            except OSError:
                errors.append(dict(root=i,path=parent,status='directory_unreadable'))
    return sorted(extra,key=lambda x:(x['root'],x['path'])),errors


def compare(roots,files,digest,sizes_only=False):
    roots=[Path(p) for p in roots]
    good='size_only' if sizes_only else 'verified'
    checks=[]
    gaps=[]
    shadow=[]
    links=0
    buf=memoryview(bytearray(8<<20))
    for i,root in enumerate(roots,1):
        if not root.is_dir():
            gaps.append(dict(root=i,status='root_unavailable'))
    for expected in files:
        name=expected['path']
        matches=[]
        for i,root in enumerate(roots,1):
            result=inspect(root/name,expected,sizes_only,buf)
            if result is None:
                continue
            result.update(root=i)
            links+=int(result.get('link',False))
            matches.append(result)
            if result['status']!=good:
                gaps.append(dict(result,path=name,expectedSize=expected['size']))
        if not matches:
            gaps.append(dict(path=name,status='missing',expectedSize=expected['size']))
        if len(matches)>1:
            shadow.append(name)
        checks.append(dict(path=name,copies=matches))
    extra,errors=inventory(roots,files)
    gaps.extend(errors)
    matched=sum(bool(c['copies']) and all(r['status']==good for r in c['copies']) for c in checks)
    complete=not gaps and matched==len(files)
    return dict(schema=1,manifestSha256=digest,mode='sizes_only' if sizes_only else 'full_sha256',
                roots=len(roots),expected=len(files),expectedBytes=sum(f['size'] for f in files),
                matched=matched,linkCount=links,duplicates=shadow,gaps=gaps,extraWeights=extra,
                sizeCheckPassed=complete,allRequiredVerified=complete and not sizes_only,
                ok=complete and not extra and not sizes_only,checks=checks)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root',type=Path,action='append',required=True,help='models folder; repeat for shared roots')
    parser.add_argument('--manifest',type=Path,default=Path(__file__).resolve().with_name('cloud-models.json'))
    parser.add_argument('--sizes-only',action='store_true',help='non-acceptance planning only (exit 3 if clean)')
    args=parser.parse_args()
    try:
        files,digest=load_manifest(args.manifest,args.sizes_only)
        result=compare(args.root,files,digest,args.sizes_only)
    except Exception as exc:
        print(json.dumps({'ok':False,'error':'invalid_manifest_or_arguments','type':type(exc).__name__}))
        return 2
    print(json.dumps(result,ensure_ascii=True,separators=(',',':')))
    if result['gaps'] or result['extraWeights']:
        return 1
    return 3 if args.sizes_only else 0


if __name__=='__main__':
    sys.exit(main())
