param(
 [Parameter(Mandatory)][ValidatePattern('^V[0-9]+(\.[0-9]+)*$')][string]$ConfirmedVersion,
 [Parameter(Mandatory)][string]$Root,
 [Parameter(Mandatory)][string]$OutputDir,
 [string]$SevenZip="$env:ProgramFiles\7-Zip\7z.exe"
)
$ErrorActionPreference='Stop'
$Root=(Resolve-Path -LiteralPath $Root).Path
if ((Get-Item -LiteralPath $Root).LinkType) {throw '根目录不得为链接'}
if (Get-Process -Name TelaStudio,tela-engine,tela-studio-web,llama-server,audiocpp_cli -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith("$Root\",[StringComparison]::OrdinalIgnoreCase) }) {throw '请先退出 Studio 和推理进程'}
$ver=Get-Content -LiteralPath "$Root\versions.json" -Raw -Encoding UTF8 | ConvertFrom-Json
if($ver.releaseVersion -cne $ConfirmedVersion){throw '清单版本与确认版本不一致。'}
New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
$OutputDir=(Resolve-Path -LiteralPath $OutputDir).Path
if ($OutputDir.StartsWith($Root,[StringComparison]::OrdinalIgnoreCase)) {throw '禁止将成品写入包内'}
$zip=Join-Path $OutputDir "随风TelaStudio整合包$ConfirmedVersion.zip"
$tag=Get-Date -Format 'yyyyMMdd-HHmmss-fff'
$tmp=Join-Path $OutputDir "build-$tag.zip"
$stage=Join-Path $OutputDir "stage-$tag"
if((Test-Path $zip) -or (Test-Path $tmp) -or (Test-Path $stage)){throw '目标已存在，拒绝覆盖'}
$preview='models\vae_approx\taeh3_decoder_int8.safetensors'
if ((Get-Item -LiteralPath "$Root\models").LinkType){throw '请先移走本机 models 联接。'}
if ((Get-ChildItem -LiteralPath "$Root\models" -Force -Recurse -Attributes ReparsePoint) -or @(Get-ChildItem -LiteralPath "$Root\models" -Force -Recurse).Count -ne 2) {throw '模型目录未隔离。'}
if ((Get-FileHash -LiteralPath "$Root\$preview").Hash -ne '47D3537C5185220F9B47F779AB83EF0B5AC38AB0E65AA782AAF83BB46BB826AB'){throw '预览解码器校验不符'}
$dirs=@('assets','bin','ffmpeg','include','lib','presets','skills','tools\audio','tools\llama')
$files=@('启动图形界面.bat','使用说明.txt','修复引擎.bat','doctor.bat','kit-config.json','LICENSE','LICENSE.Studio.txt','NOTICE.Studio.txt','LICENSE.LGPL-2.1','portable.flag','serve.bat','tela.cmd','TelaStudio.exe','THIRD_PARTY_NOTICES.txt','versions.json','tools\fix-engine.ps1',$preview)
function Assert-NoLink([string]$Rel) {
 $path=$Root
 foreach($part in $Rel.Split('\')){
   $path=Join-Path $path $part
   if((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw "目录内有链接 $path"}
 }
}
foreach ($rel in $dirs+$files){Assert-NoLink $rel}
foreach ($rel in $dirs){
 if (Get-ChildItem -LiteralPath "$Root\$rel" -Force -Recurse -Attributes ReparsePoint) {throw "目录内有链接 $rel"}
}
New-Item -ItemType Directory -Path $stage | Out-Null
foreach ($dir in 'cache\spill','cache\live_preview','data\cache','data\logs','data\uploads','projects','outputs','output','tools\compat','models\vae_approx'){
 New-Item -ItemType Directory -Path "$stage\$dir" -Force | Out-Null
}
foreach ($rel in $dirs) {Copy-Item -LiteralPath "$Root\$rel" -Destination "$stage\$rel" -Recurse -Force}
foreach ($rel in $files) {Copy-Item -LiteralPath "$Root\$rel" -Destination "$stage\$rel"}
Copy-Item -LiteralPath "$PSScriptRoot\..\..\configs\default-studio-config.json" -Destination "$stage\data\config.json"
python -X utf8 "$PSScriptRoot\verify-release.py" --directory $stage --version $ConfirmedVersion
if ($LASTEXITCODE) {throw '候选目录检查失败'}
Push-Location $stage
try {
 & $SevenZip a -tzip -mcu=on -mx=5 -mm=Deflate -mmt=4 -bsp0 $tmp '*' '-xr!*.log' '-xr!_kit-backup' '-x!models\*'
 if ($LASTEXITCODE) {throw '打包失败'}
 & $SevenZip a -tzip -mcu=on -mx=5 -mm=Deflate -bsp0 $tmp $preview
 if ($LASTEXITCODE) {throw '添加预览模型失败'}
} finally {Pop-Location}
python -X utf8 "$PSScriptRoot\verify-release.py" --zip $tmp --version $ConfirmedVersion --compare $stage
if ($LASTEXITCODE) {throw '归档内容校验失败'}
Move-Item -LiteralPath $tmp -Destination $zip
$hash=(Get-FileHash -LiteralPath $zip).Hash
[IO.File]::WriteAllText("$zip.sha256", "$hash  $([IO.Path]::GetFileName($zip))", [Text.UTF8Encoding]::new($false))
"zip=$zip bytes=$((Get-Item -LiteralPath $zip).Length) sha256=$hash"
