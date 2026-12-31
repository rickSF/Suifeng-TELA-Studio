set -eo pipefail
source env.sh
cmake --fresh -G Ninja -DCMAKE_CUDA_HOST_COMPILER=$CXX -DCMAKE_CUDA_COMPILER=/root/magi-v12/v132/cuda/bin/nvcc -S src/native -B build -DCMAKE_BUILD_TYPE=Release -DCMAKE_CUDA_ARCHITECTURES=89 -DTELA_TESTS=OFF -DTELA_ROOFLINE_BENCH=OFF
cmake --build build --parallel 8 --target tela-cli
find build -type f -name tela -exec install -m700 {} bin/tela \;
sha256sum bin/tela
