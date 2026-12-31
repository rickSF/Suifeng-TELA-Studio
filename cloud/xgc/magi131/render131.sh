#!/bin/bash
set -euo pipefail
umask 077
cd /root/magi-v12
[[ $1 =~ ^/root/magi-v12/jobs/[0-9a-f]{32}/input\.txt$ ]]
if (( $# == 3 )); then set -- "$@" 896x512 49 25 16 7 3 off off 0 native; fi
[[ $# -ge 13 && $4 =~ ^[0-9]{3,4}x[0-9]{3,4}$ && $5 =~ ^[0-9]{1,3}$ && $6 =~ ^(12\.5|25(\.0)?)$ ]]
[[ $7 =~ ^[0-9]{1,2}$ && $8 =~ ^[0-9]+(\.[0-9]+)?$ && $9 =~ ^[0-9]+(\.[0-9]+)?$ && ${10} =~ ^(on|off)$ ]]
dir=$(dirname "$1")
[[ "$(realpath "$1")" == "$1" && -f $1 && $2 == "$dir/output.mp4" && ! -e $2 && $3 =~ ^[0-9]{1,10}$ ]]
exec 7>/dev/shm/magi-render.lock
flock -n 7
M=$PWD/models
export STUDIO_MAGI_PROGRESS=1 TELA_OFFLINE=1 TELA_MODELS="$M" TELA_CACHE=$PWD/cache TELA_SPILL_DIR=$PWD/spill
export LD_LIBRARY_PATH="$PWD/engine/bin:/usr/local/cuda/lib64:/usr/local/nvidia/lib64:/usr/lib/x86_64-linux-gnu"
t=$PWD/v131/bin/tela
encoder="$M/text/Qwen3.5-27B-Q4_K_M.gguf"
[[ ${11} =~ ^(on|off)$ && ${12} =~ ^([0-9]|10)$ ]]
[[ ${13} =~ ^(native|sage|sol|hybrid)$ ]]
media=("${@:14}")
if [[ ${13} != native ]]; then
  [[ ${10} == off ]]
  export TRITON_CACHE_DIR="$PWD/v132/triton" PATH="/usr/local/cuda/bin:$PATH"
  export MAGI_ATTENTION="${13}"
fi
if [[ ${13} != native || ${10} == on ]];then
  t="$PWD/v132/bin/tela"
  if [[ ! -x "$t" ]]; then /usr/bin/python3 -I "$PWD/v132/verify132.py"; fi
fi
output=$2
if (( ${12} ));then
  [[ $6 == 12.5 ]]
  output="$dir/native.mp4"
  trap 'rm -f -- "$dir/native.mp4"' EXIT
fi
visual=0
for ((i=0;i<${#media[@]};i+=2)); do
  flag=${media[i]}
  f=${media[i+1]}
  [[ $flag == --ref || $flag == --first-frame ]]
  [[ $f == "$dir"/asset-* && -f $f && ! -L $f && $(realpath "$f") == "$f" ]]
  case "$f" in
    *.jpg|*.png|*.webp|*.mp4)
      visual=1
      if [[ $flag == --ref ]];then encoder=$PWD/v131/models/vision.safetensors;fi ;;
  esac
done
if ((visual)); then media+=(--video-vae "$M/image/wan2.2_vae.safetensors");fi
test -x "$t"
if [[ ${11} == on ]];then
  adapter="$PWD/v131/models/magi2_dmd2_v3_g0030.safetensors"
  echo "d4c574ddda264a06e2b59a0c078b69cade16cbbca3ab5fe2c7740e701684c058  $adapter" | sha256sum -c - >/dev/null
  media+=(--lora "$adapter:1.0:branch")
fi
args=(render --offline --checkpoint "$M/dit/model.safetensors.index.json" --text-encoder "$encoder" --turbo-vae "$M/turbo/model.safetensors" --audio-vae "$M/audio/ear_vae_44k.safetensors" --audio-latent-stats "$M/audio/audio_latent_stats.safetensors" --size "$4" --frames "$5" --fps "$6" --steps "$7" --shift "$8" --audio-shift "$9" --spark "${10}" --preview off --seed "$3" --prompt "@$1" "${media[@]}" -o "$output")
"$t" "${args[@]}" >"$dir/engine.log" 2>&1
if (( ${12} ));then
  ffmpeg -nostdin -loglevel error -i "$output" -map 0:v:0 -map 0:a:0 -vf "tpad=stop_mode=clone:stop_duration=1,fps=20" -t "${12}" -c:v libx264 -preset veryfast -crf 15 -pix_fmt yuv420p -af apad -c:a aac -b:a 192k -movflags +faststart "$2" 2>>"$dir/engine.log"
  ffprobe -v error -select_streams v:0 -show_entries stream=nb_frames -of csv=p=0 "$2" | grep -Fxq "$((${12}*20))"
fi
ffprobe -v error -select_streams v:0 -show_entries stream=width,height -of csv=p=0 "$2"|grep -Fxq "${4/x/,}"
