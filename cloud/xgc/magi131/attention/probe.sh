export PATH=/usr/local/cuda/bin:/usr/bin:/bin HOME=/root TRITON_CACHE_DIR=/root/magi-v12/v132/triton
export LD_LIBRARY_PATH=/root/magi-v12/engine/bin:/usr/local/cuda/lib64:/usr/local/nvidia/lib64:/usr/lib/x86_64-linux-gnu
g++ probe.cpp -I/usr/local/cuda/include -L/usr/local/cuda/lib64 -lcudart -ldl -o probe132 && ./probe132
