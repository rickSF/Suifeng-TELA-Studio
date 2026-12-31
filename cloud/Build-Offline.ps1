param([ValidateSet("cy","xgc")][string]$Side="xgc")
$ErrorActionPreference="Stop"
$repo=(Resolve-Path "$PSScriptRoot/..").Path
$revision=git -C "$repo" rev-parse HEAD
if($LASTEXITCODE -or !$revision){throw 'Git revision required'}
$buildId=node "$repo/scripts/studio-version.mjs" check
if($LASTEXITCODE -or !$buildId){throw 'release mismatch'}
if(git -C "$repo" status --porcelain --untracked-files=no){throw 'uncommitted code'}
$env:SUIFENG_BUILD_ID=$buildId
$env:SUIFENG_MODEL_SET='4fb34f180ccdfbf4f3ab5d59c94fc7eaaebe900f0753b38c6738c174681b1134'
$env:CARGO_NET_OFFLINE='true'
$old="$repo/../offline-$Side"
$tool='E:/tela-update-20261229/cloud-v11/toolchain'
$env:CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_RUSTFLAGS="--sysroot=$($tool.Replace('/','\'))"
$env:Path="$tool/venv/Scripts;$tool/venv/Lib/site-packages/ziglang;$env:Path"
$dst="$repo/../$buildId/offline-$Side"
$env:CARGO_TARGET_DIR="$dst/target-$Side"
$env:ZIG_GLOBAL_CACHE_DIR="$dst/zig-cache"
$Patch="$PSScriptRoot/chenyu/pod/chenyu-portal.patch"
if($Side -eq "cy" -and (!$Patch -or !(Test-Path $Patch))){throw 'pass the reviewed V12 portal patch'}
if(Test-Path $dst){throw "Use a fresh candidate directory, $dst already exists"}
New-Item -ItemType Directory "$dst/source" -Force|Out-Null
git -C "$repo" archive --format=tar -o "$dst/studio.tar" $revision src-tauri src/shared/cloud-release.json tools/breeze/design.py configs/breeze-model.json LICENSE NOTICE THIRD_PARTY.md
if($LASTEXITCODE){throw 'source archive'}
tar -xf "$dst/studio.tar" -C "$dst/source"
if($LASTEXITCODE){throw 'source files'}
if($Side -eq 'cy'){
  $patchPath=(Resolve-Path -LiteralPath $Patch).Path
  git -C "$dst/source" apply --check "$patchPath"
  if($LASTEXITCODE){throw 'invalid patch'}
  git -C "$dst/source" apply "$patchPath"
  if($LASTEXITCODE){throw 'portal patch failed'}
}
# Use only prebuilt dependencies from the matching toolchain. Skip every project artifact.
robocopy "$old/target-$Side" $env:CARGO_TARGET_DIR /E /XJ /R:1 /W:1 /NFL /NDL /NJH /NJS /XD 'tela-studio-*' 'tela_studio*' /XF '*tela_studio*' '*tela-studio*' | Out-Null
if($LASTEXITCODE -gt 7){throw 'cache copy'}
Set-Location "$dst/source/src-tauri"
cargo zigbuild --offline --locked --release --target x86_64-unknown-linux-gnu.2.35 --no-default-features --features web --bin tela-studio-web -j 3 *> "$dst/build.log"
if($LASTEXITCODE){Get-Content "$dst/build.log" -Tail 12;throw 'compile error'}
& "$PSScriptRoot/Verify-Offline.ps1" -Side $Side
