"""Check the portable tree or resulting ZIP without relying on legacy user state."""
import argparse, hashlib, io, json, re, sys, zipfile, stat, zlib
from pathlib import Path, PurePosixPath

def require(ok, detail):
    if not ok:
        raise SystemExit(f"FAIL: {detail}")

parser = argparse.ArgumentParser()
group = parser.add_mutually_exclusive_group(required=True)
group.add_argument('--directory', type=Path)
group.add_argument('--zip', type=Path)
parser.add_argument('--compare', type=Path)
parser.add_argument('--version', required=True)
args = parser.parse_args()
if args.zip:
    archive=zipfile.ZipFile(args.zip)
    infos=archive.infolist()
    require(len(infos)==len({i.filename.casefold() for i in infos}), 'duplicate path')
    for i in infos:
        path=PurePosixPath(i.filename)
        require(not path.is_absolute() and '..' not in path.parts and ':' not in i.filename and '\\' not in i.filename and not stat.S_ISLNK(i.external_attr>>16),i.filename)
    names={i.filename for i in infos if not i.is_dir()}
    read=archive.read
    size=lambda name:archive.getinfo(name).file_size
    for folder in ('data/logs/','data/uploads/','projects/','output/','outputs/','cache/spill/'):
        require(folder in archive.namelist(),folder)
else:
    base=args.directory
    entries=list(base.rglob('*'))
    for f in entries:
        require(not (f.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT),f)
    names={f.relative_to(base).as_posix() for f in entries if f.is_file()}
    read=lambda name:(base/name).read_bytes()
    size=lambda name:(base/name).stat().st_size

def load(name):
    return json.loads(read(name).decode('utf-8-sig'))

preview='models/vae_approx/taeh3_decoder_int8.safetensors'
require({n for n in names if n.lower().startswith('models/')}=={preview},'models')
# Engine calibration resources, not user checkpoints. Match against the bundled engine revision.
scales={'assets/h3-act-scales.safetensors':'FCA3CB231A28B72528F13956492D6C421F6F717BF0241A3E698E8488D6729BED',
        'assets/h3-image-act-scales.safetensors':'91D5B2E27F58F7CD62214B92B1565BD4BAF8E3AD88CA40B8C8FEBA7C0B4E084B',
        'assets/qwen3vl-act-scales.safetensors':'6406DFA126CC7A1D8CEF76A70C55D4985531E607F48872FACB1528621F1587EA'}
require({n for n in names if n.lower().endswith(('.safetensors','.gguf','.ckpt'))}=={preview,*scales},'unrecognized checkpoint')
for n,digest in scales.items():
    require(hashlib.sha256(read(n)).hexdigest().upper()==digest,n)
require(hashlib.sha256(read(preview)).hexdigest()=='47d3537c5185220f9b47f779ab83ef0b5ac38ab0e65aa782aaf83bb46bb826ab','decoder')
for n in names:
    low=n.lower()
    require(not low.startswith(('projects/','output/','outputs/','cache/','_kit-backup/','teladesktop/','tools/upgrade/')),n)
    require(not low.startswith('data/') or n=='data/config.json',n)
    require('teladesktop' not in low and low not in ('fix-audio-deps.ps1','fix-minimal-deps.ps1','修复音频依赖.bat','补齐极简依赖.bat'),n)
    require(not low.endswith(('.log','.tmp','.bak','.sqlite3','instance.json','settings.json','项目开发文档.md','clean-for-share.ps1','打包前清理.bat','uninstall.exe')),n)
    if low.endswith(('.json','.txt','.md','.cmd','.bat','.ps1','.html','.js','.config','.py')):
        b=read(n).lower().replace(b'\\\\',b'\\')
        require(not any(x in b for x in (b'c:\\users\\administrator',b'e:\\tela-',b'd:\\cargo-target',b'e:/tela-',b'c:/users/administrator')), 'machine path '+n)
for n in ['TelaStudio.exe','启动图形界面.bat','使用说明.txt','tela.cmd','doctor.bat','LICENSE','ffmpeg/ffmpeg.exe','ffmpeg/ffprobe.exe','tools/llama/llama-server.exe']:
    require(n in names and size(n)>0,n)
require('portable.flag' in names and size('bin/tela.exe')==12288 and size('bin/tela-engine.exe')>1000000,'runtime')
require(any(n.startswith('tools/audio/') and n.endswith('/audiocpp_cli.exe') for n in names),'audio')
require(len([n for n in names if n.startswith('tools/llama/')])>=60,'llama')
require(b'--kit-smoke' in read('启动图形界面.bat') and b'TelaStudio.exe' in read('启动图形界面.bat'),'launcher')
config=load('data/config.json')
require(config['onboardingCompleted'] and config['quantProfile']=='w4a8' and not any([config.get('customTelaBin'),config.get('comfyuiModelsDir'),config.get('platoKey'),config['mcp']['enabled'],config['mcp']['token']]),'factory settings')
ver=load('versions.json')
require(ver['releaseVersion']==args.version and 'sourceRepo' not in ver['customLayer'],'manifest')
kit=load('kit-config.json')
require(kit['quarkUrl']=='https://pan.quark.cn/s/8d8d11832367' and len(kit['tutorials'])==4,'resource links')
require('legacyDesktop' not in kit and kit['llamaServer']=='tools/llama/llama-server.exe','Studio tool paths')
require(ver['components']['telaDesktop']['role']=='reference-only' and 'artifact' not in ver['components']['telaDesktop'],'Desktop only tracked as reference')
require(b'Business Source License' in read('LICENSE'), 'engine license missing or changed')
require(b'Apache License' in read('LICENSE.Studio.txt'), 'Studio license')
require(b'rickSF/Suifeng-TELA-Studio' in read('NOTICE.Studio.txt'), 'Studio attribution')


def check_studio_instructions(text):
    require('配音与字幕' in text and 'AI 导演 MV' in text and '逐镜' in text, 'Studio navigation and director instructions')
    require('最多 32 个画面' not in text, 'obsolete MV instructions')

check_studio_instructions(read('使用说明.txt').decode('utf-8-sig'))
skill='skills/tela-manju-bundle.zip'
with zipfile.ZipFile(io.BytesIO(read(skill))) as z:
    require(z.testzip() is None and len(z.namelist())==3,'nested skill integrity')
    for n in z.namelist():
        require(z.read(n)==read('skills/'+n),n)
    txt=z.read('tela-manju-bundle/SKILL.md').decode('utf-8-sig')
    check_studio_instructions(txt)
    for v in [args.version]+[x['version'] for x in ver['components'].values()]:
        require(v in txt, 'skill '+v)
if args.zip:
    require(archive.testzip() is None,'ZIP CRC')
    if args.compare:
        original={f.relative_to(args.compare).as_posix() for f in args.compare.rglob('*') if f.is_file()}
        require(names==original,repr(names^original)[:400])
        for n in names:
            crc=0
            with (args.compare/n).open('rb') as stream:
                for block in iter(lambda:stream.read(4*1024*1024),b''):
                    crc=zlib.crc32(block,crc)
            require(crc==archive.getinfo(n).CRC,n)
print('OK',args.version,len(names),'files',sum(size(n) for n in names),'bytes; model:',preview)
