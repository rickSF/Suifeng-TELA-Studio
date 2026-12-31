import torch, math
from studio_attention import run,ordering
torch.manual_seed(1729)
n=12317
s=torch.cuda.Stream()
with torch.cuda.stream(s):
    def sample(h):return torch.randn(n,h,128,device='cuda',dtype=torch.bfloat16)
    q,k,v=sample(64),sample(8),sample(8)
    out=torch.empty_like(q)
    sinks=torch.linspace(-2,11,64,device='cuda')
    idx=torch.tensor([0,21,128,1750,4000,n-1],device='cuda')
    def ref(h):
        scores=q[idx,h].float()@k[:,h//8].float().T/math.sqrt(128)
        weights=torch.softmax(torch.cat([scores,sinks[h].expand(len(idx),1)],1),1)
        return weights[:,:-1]@v[:,h//8].float()
    refs={h:ref(h) for h in (0,7,8,35,55,63)}
    for method in (1,2):
        out.fill_(float('nan'))
        run(*(x.data_ptr() for x in (q,k,v,sinks,out)),s.cuda_stream,n,12,32,32,1,method)
        assert torch.isfinite(out).all()
        err=max((out[idx,h].float()-r).abs().max().item() for h,r in refs.items())
        print(method,err,torch.cuda.max_memory_reserved()/2**20,flush=True)
        assert err<.025
