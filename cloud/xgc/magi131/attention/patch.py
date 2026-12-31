"""Apply to the V13.1 progress-patched TELA f95327f source tree."""
from pathlib import Path
import shutil
base=Path('src/native/src/models/magi2')
def patch(name,edits):
    p=base/name
    s=p.read_text()
    for a,b in edits:
        assert s.count(a)==1,a
        s=s.replace(a,b)
    p.write_text(s)
shutil.copyfile('studio_attn.h',base/'studio_attn.h')
patch('dit.h',[('struct ForwardInput {','struct ForwardInput {\n  int phase=0, steps=0, frames=0, height=0, width=0, first=0;')])
patch('pipeline.cpp',[
 ('fwd.main_video_rows = n_video;', '''fwd.main_video_rows = n_video;
      fwd.frames=lat_t;
      fwd.height=lat_h;
      fwd.width=lat_w;
      fwd.first=has_i2v?1:0;
      fwd.phase=static_cast<int>(step_ms.size())+1;
      fwd.steps=eff_steps;'''),
 ('constexpr std::size_t k_work_headroom = std::size_t(512) << 20;',
  'const std::size_t k_work_headroom = std::size_t(std::getenv("MAGI_ATTENTION") ? 3584 : 512) << 20;'),
 ('lo.vram_work_reserve_bytes = std::size_t(6)', 'lo.vram_work_reserve_bytes = std::size_t(std::getenv("MAGI_ATTENTION") ? 9 : 6)')])
patch('dit.cpp',[
 ('#include "models/magi2/dit.h"','#include "models/magi2/dit.h"\n#include "models/magi2/studio_attn.h"'),
 ('const bool want_graph = (!streamed', 'const bool want_graph = (!std::getenv("MAGI_ATTENTION") && !streamed'),
 ('attn::attend(aa, aplan, stream);','if (!studio::attend(aa, in, stream)) attn::attend(aa, aplan, stream);')])
