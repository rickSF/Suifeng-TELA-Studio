param([Parameter(Mandatory)][string]$Root,[Parameter(Mandatory)][string]$Reports)
$ErrorActionPreference='Stop'
$qa=Join-Path $Reports ('video-'+(Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
New-Item -ItemType Directory -Path $qa | Out-Null
$qa=(Resolve-Path -LiteralPath $qa).Path
Push-Location -LiteralPath $Root
try {
[IO.File]::WriteAllText("$qa\prompt.txt",'A small red paper boat drifts on a quiet pond at dawn. Slow dolly in, fine ripples reflecting the soft orange sunrise, reeds sway in the breeze. Cinematic natural light, continuous shot.')
$baseArgs=@('render','--checkpoint','minimax_h3_hybrid_fl2va_ref2va_b25-49.safetensors','--lora','pika_h3_flex_ref2va_v1_bf16.safetensors:1.0:fold','--sampler','lcm','--spark','on','--audio','none','--size','480x832','--seed','1','--prompt',"@$qa\prompt.txt")
foreach ($mode in 'pika','preview') {
  $opts=if ($mode -eq 'pika') { @('--knots','1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0','--frames','22') } else { @('--steps','1','--frames','3','--preview','vae') }
  & .\tela.cmd @baseArgs @opts -o "$qa\$mode.mp4" *> "$qa\$mode.log"
  $code=$LASTEXITCODE
  "exit=$code" | Add-Content "$qa\$mode.log"
  if ($code -ne 0) {throw "GPU render failed ($code), see $qa\$mode.log"}
  $info=& .\ffmpeg\ffprobe.exe -v error -select_streams v:0 -show_entries stream=nb_frames,width,height,codec_name,duration -of json "$qa\$mode.mp4" | ConvertFrom-Json
  $stream=$info.streams[0]
  if($LASTEXITCODE -or $stream.width -ne 480 -or $stream.height -ne 832 -or $stream.codec_name -ne 'h264' -or [int]$stream.nb_frames -lt 1 -or ($mode -eq 'pika' -and [int]$stream.nb_frames -ne 22)){throw "Invalid video $qa\$mode.mp4"}
  if($mode -eq 'preview' -and (Select-String -LiteralPath "$qa\$mode.log" -Pattern 'fall(?:ing)? back to linear|fallback to linear' -Quiet)){throw 'VAE preview fell back to linear'}
  $stream | ConvertTo-Json | Add-Content -LiteralPath "$qa\$mode.log"
  "$mode OK $($stream.nb_frames) frames $qa\$mode.mp4"
}
} finally {Pop-Location}
