"""Check the private engine receipt and restore the executable bit after platform deduplication."""
from pathlib import Path
import hashlib,os,stat,secrets,shutil
ROOT=Path('/root/magi-v12')
cli=ROOT/'v132/bin/tela'
def verify(p):
 h=hashlib.sha256()
 with p.open('rb') as f:
  for chunk in iter(lambda:f.read(2**22),b''):h.update(chunk)
 if h.hexdigest()!='6e214c25506c8283215fb8a6dc2d88447d8864ec2fcf2eb8026101f827f7ee79':raise RuntimeError('MAGI-2 CLI integrity')
if ROOT.resolve()!=ROOT or cli.parent.resolve()!=cli.parent or ROOT.stat().st_uid!=0 or ROOT.stat().st_mode&0o077:raise RuntimeError('unsafe root')
verify(cli)
if cli.is_symlink():
 if not cli.resolve().is_relative_to('/.xgcos/.links') or not any(r.split()[1]=='/.xgcos/.links' and 'ro' in r.split()[3].split(',') for r in Path('/proc/mounts').read_text().splitlines()):raise RuntimeError('mount')
 if not os.access(cli,os.X_OK):
  tmp=cli.with_name('.magi-'+secrets.token_hex(12))
  with tmp.open('xb') as out,cli.open('rb') as inp:
   shutil.copyfileobj(inp,out,2**22)
   out.flush();os.fsync(out.fileno())
  verify(tmp)
  tmp.chmod(0o700)
  tmp.replace(cli)
elif cli.stat().st_uid==0 and stat.S_ISREG(cli.stat().st_mode) and cli.stat().st_nlink==1:
 cli.chmod(0o700)
else:raise RuntimeError('unsafe binary')
