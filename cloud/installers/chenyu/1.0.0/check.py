"""Standalone offline checks. No cloud calls, binaries or project files are executed."""
import json
import os
from pathlib import Path
import tempfile
from unittest import mock
import sys
import install as inst
import audiocpp_cli as audio

def run(folder):
    passed=[]
    def check(name,condition):
        if not condition:
            raise RuntimeError(name)
        passed.append(name)
    def blocked(name,fn):
        try:
            fn()
        except (ValueError,FileNotFoundError):
            passed.append(name)
            return
        raise RuntimeError(name)
    root=Path(folder).resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="cy-install-",dir=Path(__file__).resolve().parent) as tmp:
        tmp=Path(tmp)
        layers={}
        for role in ("private","paired"):
            p=root/(role+"-1.0.0.tar.gz")
            pack=inst.verified_payload(p,role)
            layers[role]=pack
            check(role+"_signed_overlay",inst.sha(pack["bin/tela-studio-web"])==inst.ELF)
            check(role+"_entry",("pod/start_private.py" in pack)==(role=="private") and ("pod/service.py" in pack)==(role=="paired"))
            check(role+"_runtime_ledger",len(json.loads(pack["pod/runtime.json"]))==753)
            rows=json.loads(pack["pod/cloud-models.json"])["files"]
            check(role+"_model_ledger",len(rows)==27 and sum(x["size"] for x in rows)==175112391382)
            blocked(role+"_wrong_target",lambda:inst.verified_payload(p,"paired" if role=="private" else "private"))
        bad=tmp/"incorrect.tar.gz"
        bad.write_bytes(b"not a deployment")
        blocked("corrupt_overlay",lambda:inst.verified_payload(bad,"private"))
        for i,item in enumerate(["../file","/etc","../","x/./x","x//x","x\\y","x:y"]):
            blocked("path_"+str(i),lambda:inst.relative(item))
        sample=tmp/"weight"
        sample.write_bytes(b"sample")
        digest=inst.sha(sample.read_bytes())
        check("input_valid",inst.verify_file(sample,[tmp],digest,6)[0]==sample)
        blocked("input_root",lambda:inst.verify_file(sample,[tmp/"other"],digest))
        blocked("input_digest",lambda:inst.verify_file(sample,[tmp],"0"*64))
        blocked("input_size",lambda:inst.verify_file(sample,[tmp],digest,42))
        with mock.patch.object(inst,"TARGET",tmp),mock.patch.object(sys,"platform","linux"):
            blocked("occupied_target",lambda:inst.install({},{}))
        check("adapter_relative",Path(audio.SERVER).parent.name=="cuda" and Path(audio.SERVER).name=="audiocpp_server")
        with mock.patch.dict(os.environ,{"TELA_WEB_PASSWORD":"test","SUIFENG_PORTAL_DIR":"test","HTTP_PROXY":"test"}):
            check("child_env",not {"TELA_WEB_PASSWORD","SUIFENG_PORTAL_DIR","HTTP_PROXY"}.intersection(audio.server_env()))
        with mock.patch.object(audio,"HTTPConnection") as client:
            for i,url in enumerate(["https://invalid.invalid", "http://localhost:9000/v1/models","http://127.0.0.1:9000/other",
                                    "http://127.0.0.1:22/health","http://127.0.0.1:9000/v1/tasks/run"]):
                blocked("audio_dest_"+str(i),lambda:audio.http_json(url))
            check("invalid_dest_never_connected",not client.called)
            response=client.return_value.getresponse.return_value
            response.status=302
            blocked("redirect_rejected",lambda:audio.http_json("http://127.0.0.1:9100/health"))
            response.status=200
            response.read.return_value=b'{"ok":true}'
            check("mock_status",audio.http_json("http://127.0.0.1:9100/health")=={"ok":True})
    return dict(version="1.0.0",passed=passed,count=len(passed),liveInstall=False,requestsSent=0,
                modelChecks="manifest only",runtimeChecks="manifest only",gpu=False)
if __name__=="__main__":
    print(json.dumps(run(sys.argv[1]),indent=2))
