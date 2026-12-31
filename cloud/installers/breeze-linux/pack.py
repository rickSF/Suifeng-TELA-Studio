"""Offline private inference layer. No model payloads, level above target tools/breeze."""
from pathlib import Path
import ast, gzip,hashlib,io,json,re,tarfile
from install import read_lock
HERE=Path(__file__).resolve().parent
MANIFEST=HERE.parents[2]/'configs/breeze-model.json'
def sha(b):return hashlib.sha256(b).hexdigest()
def source_list():
    yield 'LICENSE'
    yield 'web/tts_engine.py'
    for prefix, names in (
        ('breeze_infer','__init__ runtime templates audio'),
        ('models','__init__ breeze_backbone_factory breeze_base_config breeze_config breeze fast_streaming generation_breeze logits_process t5gemma2_compat text_encoder_graph warmup_profile'),
        ('models/cudagraph','__init__ backbone_graph backbone_prefill_graph depth_decoder_graph sampling'),
        ('models/stream_runtime','__init__ core/__init__ core/compat inference/__init__ stream/__init__ stream/kv_cache stream/lane stream/runtime stream/state stream/workspace')):
        for name in names.split():yield f'{prefix}/{name}.py'
def collect(SRC, NOTICE):
    files={}
    for name in source_list():
        f=SRC/name
        assert f.resolve()==f and f.is_file()
        data=f.read_bytes()
        if name=='web/tts_engine.py':
            text=data.decode('utf8')
            short,sep,_=text.partition('# ------------------------------------------------------------ 多人对话')
            assert sep and 'def _mode_of' in short and 'def synthesize_dialogue' not in short
            # This private subset deliberately does not support any reference audio or dialogue.
            marker='    if not _STATE.ready:\n        raise TTSError("模型还没加载。请先点「加载模型」。")'
            assert short.count(marker)==1
            data=short.replace(marker,'    # Studio private design-only subset. No voice references.\n    if ref_audio_path or ref_text or not instruction:\n        raise TTSError("Voice design only")\n'+marker).encode('utf8')
        if name.endswith('.py'):
            ast.parse(data,feature_version=(3,10))
        files[name]=data
    files['web/__init__.py']=b'"""Private, offline Breeze voice design only."""\n'
    files['NOTICE']=b'Private offline integration of Breeze TTS 2. The inferred voice is for research or noncommercial use only. The upstream Apache-2.0 runtime is included with web/tts_engine.py restricted to single-speaker text-only design. See LICENSE. The weights require their own LICENSE and NOTICE. No service or sharing rights are granted here.\n'
    weights=MANIFEST.read_bytes()
    assert sha(weights)=='0fe639ba640ae1197a5f8d567812614ce829e48ccd379d7e288332124f4eae4a'
    files['model-manifest.json']=weights
    plain=NOTICE.read_bytes()
    assert sha(plain)=='aa6e76de92ad513acb51d04ece9c19a125919908e56afedfc326ba7a07e09979'
    files['model-NOTICE']=plain
    files['install.py']=(HERE/'install.py').read_bytes()
    for v in (10,11,12):
        rows=read_lock(v)
        assert len(rows)==72
        k=f'lock-cp3{v}.json'
        files[k]=(HERE/k).read_bytes()
    for name,data in files.items():
        assert not re.search(rb'(?i)\b[a-zA-Z]:[\\/]|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bsk-[A-Za-z0-9-]{18,}|(?i:bearer +[a-z0-9]{10,})',re.sub(rb'https?://',b'',data)),name
    manifest=''.join(f'{sha(data)}  {name}\n' for name,data in sorted(files.items())).encode()
    files['SHA256SUMS']=manifest
    return files
def pack(source, notice, destination):
    files=collect(source, notice)
    out=io.BytesIO()
    with gzip.GzipFile(fileobj=out,mode='wb',filename='',mtime=0) as gz,tarfile.open(fileobj=gz,mode='w') as tar:
        for name,blob in sorted(files.items()):
            t=tarfile.TarInfo(name); t.size=len(blob); t.mode=0o600
            tar.addfile(t,io.BytesIO(blob))
    data=out.getvalue()
    with tarfile.open(fileobj=io.BytesIO(data)) as t:
        assert {m.name:t.extractfile(m).read() for m in t.getmembers() if m.isreg()}==files
    digest=sha(data)
    archive=destination/f'breeze-linux-{digest[:12]}.tar.gz'
    if archive.exists():assert sha(archive.read_bytes())==digest
    else:archive.write_bytes(data)
    print(archive.name,len(files),len(data),digest,sha(files['SHA256SUMS']))
if __name__=='__main__':
    import argparse
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source',type=Path,required=True)
    parser.add_argument('--notice',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args()
    if not __debug__ or not args.source.is_dir() or not args.notice.is_file() or not args.out.is_dir():
        parser.error("Use Python with assertions enabled and existing source, notice, and output paths")
    pack(args.source, args.notice, args.out)
