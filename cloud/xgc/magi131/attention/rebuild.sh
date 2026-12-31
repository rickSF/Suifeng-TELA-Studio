set -euo pipefail
source env.sh
/usr/bin/g++ -std=c++17 -O3 -fPIC -shared bridge.cpp -I/root/miniconda3/include/python3.12 -L/root/miniconda3/lib -Wl,-rpath,/root/miniconda3/lib -lpython3.12 -o bin/attention.new
mv bin/attention.new bin/attention.so
cmake --build build --parallel 6 --target tela-cli
install -m700 build/tela bin/tela.new
mv bin/tela.new bin/tela
sha256sum bin/{tela,attention.so}
