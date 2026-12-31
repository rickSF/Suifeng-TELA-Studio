#!/bin/bash
set -euo pipefail
umask 077
cd /root/magi-v12
[[ $1 =~ ^/root/magi-v12/jobs/[0-9a-f]{32}/input\.txt$ ]]
if (( $# == 3 )); then set -- "$@" 896x512 49 25 16 7 3 off; fi
[[ $# == 10 && $4 =~ ^[0-9]{3,4}x[0-9]{3,4}$ && $5 =~ ^[0-9]{1,3}$ && $6 =~ ^(12\.5|25(\.0)?)$ ]]
[[ $7 =~ ^[0-9]{1,2}$ && $8 =~ ^[0-9]+(\.[0-9]+)?$ && $9 =~ ^[0-9]+(\.[0-9]+)?$ && ${10} =~ ^(on|off)$ ]]
dir=$(dirname "$1")
[[ "$(realpath "$1")" == "$1" && -f $1 && $2 == "$dir/output.mp4" && ! -e $2 && $3 =~ ^[0-9]{1,10}$ ]]
exec 7>/dev/shm/magi-render.lock
flock -n 7
M=$PWD/models
export TELA_OFFLINE=1 TELA_MODELS="$M" TELA_CACHE=$PWD/cache TELA_SPILL_DIR=$PWD/spill
export LD_LIBRARY_PATH="$PWD/engine/bin:/usr/local/cuda/lib64:/usr/local/nvidia/lib64:/usr/lib/x86_64-linux-gnu"
t=$PWD/engine/bin/tela
test -x "$t"
args=(render --offline --checkpoint "$M/dit/model.safetensors.index.json" --text-encoder "$M/text/Qwen3.5-27B-Q4_K_M.gguf" --turbo-vae "$M/turbo/model.safetensors" --audio-vae "$M/audio/ear_vae_44k.safetensors" --audio-latent-stats "$M/audio/audio_latent_stats.safetensors" --size "$4" --frames "$5" --fps "$6" --steps "$7" --shift "$8" --audio-shift "$9" --spark "${10}" --preview off --seed "$3" --prompt "@$1" -o "$2")
"$t" "${args[@]}" >"$dir/engine.log" 2>&1
ffprobe -v error -select_streams v:0 -show_entries stream=width,height -of csv=p=0 "$2"|grep -Fxq "${4/x/,}"
