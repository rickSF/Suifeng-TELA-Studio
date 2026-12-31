"""Single-card, zero-copy TELA attention extension. All operations use the caller's stream."""
import math, sys
from functools import lru_cache
import torch

def _view(ptr, shape, dtype=torch.bfloat16):
    device=torch.device("cuda:0")
    t=torch.empty(0,device=device,dtype=dtype)
    storage=torch._C._construct_storage_from_data_pointer(ptr,device,math.prod(shape)*t.element_size())
    return t.set_(storage,0,shape)

@lru_cache(2)
def ordering(n, frames, h, w, first):
    # Morton order within each generated frame. Pinned frame and all conditions are exact.
    def spread(x):
        return sum(((x>>b)&1)<<(2*b) for b in range(x.bit_length()))
    area=h*w
    start=first*area
    end=frames*area
    assert 0<=start<end<=n
    tile=sorted(range(area),key=lambda i:spread(i%w)+2*spread(i//w))
    indices=[base+i for base in range(start,end,area) for i in tile]
    indices.extend(range(start))
    indices.extend(range(end,n))
    return torch.tensor(indices,device='cuda',dtype=torch.long),end-start

def sage(q,k,v,sinks):
    from sageattention.quant_per_block import per_block_int8
    from sage_sink import forward
    # Batch one, eight query heads and one KV head. Correct the sink after smoothing K.
    mean=k.mean(dim=0,keepdim=True)
    shift=torch.bmm(q.transpose(0,1).float(),mean.float().reshape(1,128,1).expand(q.size(1),128,1))
    sink=(sinks[:,None]-shift.squeeze(-1)/math.sqrt(128))*math.log2(math.e)
    qi,qs,ki,ks=per_block_int8(q[None],(k-mean)[None],tensor_layout='NHD')
    return forward(qi,ki,v[None].half(),qs,ks,sink.contiguous(),tensor_layout='NHD',output_dtype=q.dtype)[0]

def sol(q,k,v,sinks,order,generated):
    from comfy_kitchen.backends.cuda import sol_attn
    n,heads,d=q.shape
    # Each batch owns one query head and its corresponding KV head.
    # Distribute exp(sink) across one zero block to keep conditioning exact.
    def pack(x):
        block=x.new_zeros((heads,n+64,1,d))
        block[:,:n,0].copy_(x.index_select(0,order).transpose(0,1))
        return block
    bias=sinks.new_zeros((heads,n+64))
    bias[:,n:]=sinks[:,None]-math.log(64)
    exact=[generated//64, (n+127)//64]
    y=sol_attn(pack(q),pack(k),pack(v),tau=-1.3,sink_blocks=exact,sink_q=exact,key_bias=bias,tail=True)
    return y[:,:n,0].transpose(0,1)

_seen=set()
@torch.inference_mode()
def run(qp,kp,vp,sp,op,stream,n,frames,h,w,first,method):
    with torch.cuda.stream(torch.cuda.ExternalStream(stream,device=0)):
        q,k,v,out=(_view(ptr,(n,heads,128)) for ptr,heads in ((qp,64),(kp,8),(vp,8),(op,64)))
        sinks=_view(sp,(64,),torch.float32)
        if method==2:
            order,generated=ordering(n,frames,h,w,first)
        for j in range(8):
            a=slice(j*8,j*8+8)
            args=(q[:,a],k[:,j:j+1],v[:,j:j+1],sinks[a])
            if method==1:
                y=sage(*args)
                out[:,a].copy_(y)
            else:
                y=sol(*args,order,generated)
                out[:,a].index_copy_(0,order,y)
            if method not in _seen:
                if not torch.isfinite(y).all().item():
                    raise ValueError("nonfinite attention")
                _seen.add(method)
            del y
    return True
