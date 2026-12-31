param([ValidateSet("cy","xgc")][string]$Side)
$ErrorActionPreference='Stop'
$repo=(Resolve-Path "$PSScriptRoot/..").Path
$revision=git -C "$repo" rev-parse HEAD
if($LASTEXITCODE -or !$revision){throw 'Git revision required'}
$buildId=node "$repo/scripts/studio-version.mjs" check
if($LASTEXITCODE -or !$buildId){throw 'release mismatch'}
if(git -C "$repo" status --porcelain --untracked-files=no){throw 'uncommitted code'}
$dst="$repo/../$buildId/offline-$Side"
$env:CARGO_TARGET_DIR="$dst/target-$Side"
# LTO can inline the seventeenth byte of a dispatch key. Check the full source,
# the first 16 literal bytes and distinct error/CLI strings in the compiled ELF.
$dispatch=Get-Content "$dst/source/src-tauri/src/web/dispatch.rs" -Encoding utf8 -Raw
if(!$dispatch.Contains('"run_creative_tool" =>') -or !$dispatch.Contains('ops::run_creative_tool(state, a.request)')){throw 'missing full dispatch'}
foreach($file in @('commands/kit.rs','commands/kit/model_assets.rs','commands/kit/prompt_models.rs','commands/h3.rs','commands/creative.rs','tela/cli.rs','commands/studio_media.rs','commands/studio_media/breeze.rs','tela/refmod.rs')){
 $ref = (git -C "$repo" rev-parse "${revision}:src-tauri/src/$file")
 $oid = (git -C "$repo" hash-object --path="src-tauri/src/$file" "$dst/source/src-tauri/src/$file")
 if (!$ref -or $ref -cne $oid) {throw "source drift $file"}
}
$bin="$env:CARGO_TARGET_DIR/x86_64-unknown-linux-gnu/release/tela-studio-web"
$bytes=[IO.File]::ReadAllBytes($bin)
if([BitConverter]::ToString($bytes,0,6) -ne '7F-45-4C-46-02-01' -or $bytes[18] -ne 62){throw 'wrong target'}
$str=[Text.Encoding]::UTF8.GetString($bytes)
foreach($token in 'audio_models/tts/breeze-tts-2','check_weights','Breeze TTS 2'){if(!$str.Contains($token)){throw "missing $token"}}
foreach($token in $buildId,'4fb34f180ccdfbf4f3ab5d59c94fc7eaaebe900f0753b38c6738c174681b1134','run_creative_too','未知的创作工具','角色卡精度无效','蒙版和原片宽高不同','--retention','refmod=','facefix','word_timestamps','--list-loaders'){if(!$str.Contains($token)){throw "missing $token"}}
foreach($token in '/api/auth/portal','SUIFENG_PORTAL_DIR','__Host-suifeng-check','x-suifeng-origin'){if($str.Contains($token) -ne ($Side -eq 'cy')){throw "platform mismatch $token"}}
[pscustomobject]@{side=$Side;revision=$revision;elf=$bin;sha256=(Get-FileHash $bin).Hash;bytes=$bytes.Length;release=$buildId.Substring(1);dispatchSourceVerified=$true;elfStaticMarkers=$true;linuxExecuted=$false;deployable=$false;cloudOperation=$false}|ConvertTo-Json|Tee-Object "$dst/offline.json"
