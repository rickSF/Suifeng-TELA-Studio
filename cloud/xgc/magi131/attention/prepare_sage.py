"""Build a private SageAttention 1.0.6 Triton variant with MAGI sink logits.
Preserve the installed package and its license. Reject changed upstream code.
"""
from pathlib import Path
from importlib.metadata import version
assert version('sageattention') == '1.0.6'
p = Path('deps/sageattention/attn_qk_int8_per_block.py')
s = p.read_text()
for old,new in [
    ('K_scale, Out,','K_scale, Out, Sink,'),
    ('tl.zeros([BLOCK_M], dtype=tl.float32) - float("inf")',
     'tl.load(Sink + off_h * qo_len + offs_m, mask=offs_m < qo_len, other=0.)'),
    ('m_ij = tl.maximum', 'qk = tl.where(k_mask, qk, -float("inf"))\n        m_ij = tl.maximum'),
    ('v, q_scale, k_scale, tensor_layout=', 'v, q_scale, k_scale, sink, tensor_layout='),
    ('q_scale, k_scale, o,','q_scale, k_scale, o, sink,')
]:
    assert s.count(old)==1,old
    s=s.replace(old,new)
Path('sage_sink.py').write_text('# Modified for MAGI-2 sink logits and masked tails. See SageAttention license.\n'+s)
