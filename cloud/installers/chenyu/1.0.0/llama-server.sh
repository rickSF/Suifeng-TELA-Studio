#!/bin/sh
set -eu
d=$(dirname "$(readlink -f "$0")")
c="$d/../compat/usr/lib/x86_64-linux-gnu"
unset TELA_WEB_PASSWORD TELA_WEB_TOKEN
cd "$d"
export GGML_BACKEND_PATH="$d/libggml-cuda.so"
exec "$c/ld-linux-x86-64.so.2" --library-path "$c:$d:/usr/local/cuda/lib64" "$d/llama-server.bin" "$@"
