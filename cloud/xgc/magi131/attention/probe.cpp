#include <cuda_runtime.h>
#include <dlfcn.h>
#include <cstdio>
#include "studio_attn.h"
int main(){
 auto f=studio::resolve(); if (!f) {puts(dlerror()); return 1;}
 cudaStream_t s; cudaStreamCreate(&s);
 int n=12317;
 void *q,*k,*v,*o,*a;
 auto alloc=[&](void **p,long bytes){cudaMalloc(p,bytes);cudaMemsetAsync(*p,60,bytes,s);};
 alloc(&q,n*64*256);alloc(&k,n*8*256);alloc(&v,n*8*256);alloc(&a,64*4);alloc(&o,n*64*256);
 for(int i=1;i<=2;i++){
 auto rc=f(q,k,v,a,o,s,n,12,32,32,1,i);
 printf("method=%d used=%d cuda=%d\n",i,rc,int(cudaStreamSynchronize(s)));fflush(stdout);
 if(rc!=1)return 1;
 }
}
