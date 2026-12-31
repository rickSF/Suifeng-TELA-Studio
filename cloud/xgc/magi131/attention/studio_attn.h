#pragma once
#include <cstdlib>
#include <cstdio>
#include <cstring>
#include <stdexcept>
#include <dlfcn.h>
namespace studio {
using Entry=int (*)(const void*,const void*,const void*,const void*,void*,void*,int,int,int,int,int,int);
inline Entry resolve() {
    auto* h=dlopen("/root/magi-v12/v132/bin/attention.so",RTLD_NOW|RTLD_GLOBAL);
    return h?reinterpret_cast<Entry>(dlsym(h,"magi_attention")):nullptr;
}
template<class Args,class Input>
bool attend(const Args& a,const Input& in,void* stream) {
    const auto mode=std::getenv("MAGI_ATTENTION");
    if (!mode || in.spark_enabled) return false;
    const bool edge=in.phase==1 || in.phase==in.steps;
    int method=0;
    if (!std::strcmp(mode,"sage")) method=1;
    if (!std::strcmp(mode,"sol") && !edge) method=2;
    if (!std::strcmp(mode,"hybrid")) method=edge?1:2;
    static thread_local bool unavailable=false;
    static thread_local unsigned calls[3]={};
    const bool eligible=a.rows>=12288 && a.heads==64 && a.kv_heads==8 && a.sinks &&
        a.q_row_stride==8192 && a.kv_row_stride==1024 && in.frames>in.first &&
        in.height*in.width*in.frames==in.main_video_rows && a.rows>=in.main_video_rows && stream;
    if (!eligible || unavailable) method=0;
    if (method) {
        static const auto entry=resolve();
        int used=entry?entry(a.q,a.k,a.v,a.sinks,a.out,stream,a.rows,in.frames,in.height,in.width,in.first,method):0;
        if (used<0) throw std::runtime_error("MAGI attention failure, aborting invalid render");
        if (!used) { unavailable=true; method=0; }
    }
    ++calls[method];
    std::fprintf(stderr,"MAGI_ATTN step=%d rows=%d native=%u sage=%u sol=%u\n",in.phase,a.rows,calls[0],calls[1],calls[2]);
    return method!=0;
}
}
