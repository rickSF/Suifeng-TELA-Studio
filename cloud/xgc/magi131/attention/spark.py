"""Apply after patch.py. Use the TELA Spark planner for grouped query attention."""
from pathlib import Path
root=Path('src/native/src')
def edit(path,changes):
    p=root/path
    s=p.read_text()
    for a,b in changes:
        assert s.count(a)==1,a
        s=s.replace(a,b)
    p.write_text(s)
# Rotate through the eight queries sharing each KV head while estimating its covariance.
edit('kernels/attn/spark/reblock_project.cu',[
('domain.rows[domain.samples[first + warp]], h, lane, x);',
 '''domain.rows[domain.samples[first + warp]],
            (src.input==Input::normed && src.row_stride==8192 && src.kv_row_stride==1024 && domain.heads==8)
            ? h*8+((first+warp)%8) : h, lane, x);''')])
edit('models/magi2/dit.h',[('void ensure_spark_perm(int sparse_rows,','void ensure_spark_perm(int sparse_rows, const ForwardInput& in,')])
edit('models/magi2/dit.cpp',[
('#include "models/magi2/studio_attn.h"', '#include "models/magi2/studio_attn.h"\n#include "kernels/attn/spark/reblock.h"'),
('void Dit::ensure_spark_perm(int sparse_rows,','void Dit::ensure_spark_perm(int sparse_rows, const ForwardInput& in,'),
('ensure_spark_perm(spark_sparse_rows(in.valid_rows, in.sizes, in.main_video_rows), stream);',
 'ensure_spark_perm(spark_sparse_rows(in.valid_rows, in.sizes, in.main_video_rows), in, stream);'),
('const int heads = weights_.config().q_heads;', 'const int heads = weights_.config().q_heads + 10;'),
('  CUDA_CHECK(cudaMemcpyAsync(spark_perm_arena_.at(0), host_perm.data()', '''  if (sparse_rows>=attn::k_spark_min_sparse_rows && in.frames*in.height*in.width==sparse_rows) {
    auto samples=attn::hilbert_samples({in.frames,in.height,in.width});
    std::copy(samples.begin(),samples.end(),host_perm.end()-sparse_rows);
  }
  CUDA_CHECK(cudaMemcpyAsync(spark_perm_arena_.at(0), host_perm.data()'''),
('              (in.spark_enabled && in.spark_topk', '''              (in.spark_enabled && l+1<cfg.num_layers && valid>=attn::k_spark_min_sparse_rows &&
               cfg.q_heads==64 && cfg.kv_heads==8 && (measuring ||
                 (in.phase>std::min(4,in.steps/4) && in.main_video_rows>=attn::k_spark_min_sparse_rows &&
                  in.main_video_rows==in.frames*in.height*in.width && in.main_video_rows<=in.sizes[0] && in.main_video_rows<=valid))
               && in.spark_topk'''),
('const std::size_t aws_b =\n              (valid', 'std::size_t aws_b =\n              (valid'),
('          const nn::Workspace aws = c.alloc_ws(aws_b);','''          if (active_spark) {
            aws_b=std::max(aws_b,attn::reblock_bytes(measuring?valid:in.main_video_rows,8));
            if (measuring) aws_b=std::max(aws_b,attn::workspace_bytes(attn_path_,valid,cfg.q_heads,valid,cfg.kv_heads));
          }
          const nn::Workspace aws = c.alloc_ws(aws_b);'''),
('const auto* perm_ptr = reinterpret_cast<const std::int32_t*>(spark_perm_arena_.at(0));','auto* perm_ptr = reinterpret_cast<std::int32_t*>(spark_perm_arena_.at(0));'),
('                aplan.key_permutation = perm_ptr;', '''                const int n=aplan.sparse_rows;
                auto* keys=perm_ptr+64*n;
                attn::Domain domain{keys+8*n,keys+9*n,n,8};
                attn::Source src{};
                src.q=q_seq.data; src.k=k_seq.data; src.v=v_seq.data;
                src.input=attn::Input::normed;
                src.head_stride=128; src.row_stride=q_dim; src.kv_row_stride=kv_dim;
                attn::reblock(src,domain,nullptr,aws.data,keys,keys,stream);
                for (int j=0;j<8;++j) {
                  const std::size_t pitch=std::size_t(n)*sizeof(int);
                  CUDA_CHECK(cudaMemcpy2DAsync(perm_ptr+j*n,8*pitch,keys,pitch,pitch,8,cudaMemcpyDeviceToDevice,stream));
                }
                aplan.key_permutation=keys;
                if (l==0) std::fprintf(stderr,"MAGI_SPARK step=%d path=%s reblock=1 topk=%.2f rows=%d\\n",in.phase,
                  aa.path==attn::Path::mma_fp8?"fp8":"int8",aplan.topk,n);'''),
('!std::getenv("MAGI_ATTENTION") && !streamed','!in.spark_enabled && !std::getenv("MAGI_ATTENTION") && !streamed')])
