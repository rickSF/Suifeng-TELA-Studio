"""Only installed on an XGC single-user Studio image. Ride existing Jupyter auth."""
import os,re,sys
from pathlib import Path
def _jupyter_server_extension_points():
    return [{"module":"suifeng_xgc"}]
def _load_jupyter_server_extension(server_app):
    iid=os.environ.get("XGC_INSTANCE_ID","")
    if not re.fullmatch("[a-z0-9]{16}",iid):return
    p=Path("/root/suifeng-v12-5ef260a/pair")
    if not p.is_dir() or p.resolve()!=p or p.stat().st_uid!=0 or p.stat().st_mode&0o077:return
    previous=os.environ.get("SUIFENG_PAIR_V1")
    try:
        sys.path.insert(0,str(p))
        import suifeng_pair, pair_ipc, pair_core
        if any(Path(x.__file__).resolve().parent!=p for x in (suifeng_pair,pair_ipc,pair_core)):return
        os.environ["SUIFENG_PAIR_V1"]="verified-single-user"
        suifeng_pair._load_jupyter_server_extension(server_app)
    finally:
        if sys.path[0]==str(p):sys.path.pop(0)
        if previous is None:os.environ.pop("SUIFENG_PAIR_V1",None)
        else:os.environ["SUIFENG_PAIR_V1"]=previous
