export V=/root/magi-v12/v132
export B=/root/suifeng-v12-5ef260a/studio/tools/breeze/runtime/venv/lib/python3.12/site-packages
export PATH=$V/gcc/bin:/root/miniconda3/bin:/root/magi-v12/v132/cuda/bin:/usr/local/bin:/usr/bin:/bin
export PYTHONPATH=$V/deps:$B
export PYTHONNOUSERSITE=1 PYTHONDONTWRITEBYTECODE=1 TRITON_CACHE_DIR=$V/triton
export CXX=$V/gcc/bin/x86_64-conda-linux-gnu-g++ CC=$V/gcc/bin/x86_64-conda-linux-gnu-gcc
export CUDAHOSTCXX=$CXX
