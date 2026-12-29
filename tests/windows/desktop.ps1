param(
 [Parameter(Mandatory)][string]$Root,
 [Parameter(Mandatory)][string]$Reports,
 [switch]$ExpectMinimal
)
$ErrorActionPreference='Stop'
$Root=(Resolve-Path -LiteralPath $Root).Path
New-Item -ItemType Directory -Path $Reports -Force | Out-Null
$Reports=(Resolve-Path -LiteralPath $Reports).Path
$stamp=Get-Date -Format 'yyyyMMdd-HHmmss-fff'
$env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $Reports "WebView-$stamp"
$report=Join-Path $Root 'data\logs\kit-smoke.json'
$exe=Join-Path $Root 'TelaStudio.exe'
if (!(Get-Content "$Root\启动图形界面.bat" -Raw).Contains('--kit-smoke') -or ![Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($exe)).Contains('kit-smoke.json')){throw '未找到隐藏自检入口'}
$before=Get-Date
$test=Start-Process -FilePath $env:ComSpec -WorkingDirectory $Root -WindowStyle Hidden -ArgumentList '/d /c 启动图形界面.bat --kit-smoke' -PassThru -RedirectStandardError "$Reports\smoke-$stamp.err" -RedirectStandardOutput "$Reports\smoke-$stamp.out"
if (!$test.WaitForExit(65000)) {throw '自检超时'}
if ($test.ExitCode -ne 0 -or !(Test-Path -LiteralPath $report) -or (Get-Item $report).LastWriteTime -lt $before) { throw "启动自检未返回新报告，退出码 $($test.ExitCode)" }
$res=Get-Content -LiteralPath $report -Raw -Encoding UTF8 | ConvertFrom-Json
Copy-Item -LiteralPath $report -Destination "$Reports\desktop-$stamp.json"
$inv=$res.doctor.inventory
if (!$res.frontend -or !$res.doctor.hasTelaBin -or !$res.doctor.hasFfmpeg -or !$res.kit.audio.runtime -or !$res.kit.audio.ffmpeg -or $res.kit.tutorials.Count -ne 4 -or !$inv.hasPreviewTae) { throw '组件检查未通过' }
if ($ExpectMinimal) {
 if ($res.kit.audio.clone -or $res.kit.audio.asr -or $res.kit.audio.align -or $inv.videoReady -or $inv.hasIdeogram -or $inv.hasH3Image -or $res.kit.llamaReady) {throw '最小包串用了外部模型'}
} elseif (!$inv.videoReady -or !$inv.hasH3Image -or !$inv.hasIdeogram -or !$inv.hasImageVae -or !$res.kit.llamaReady) {throw '完整模型未能识别'}
[pscustomobject]@{frontend=$res.frontend; root=$res.kit.rootDir; h3=$inv.hasH3Image; video=$inv.videoReady; ideogram=$inv.hasIdeogram; imageVae=$inv.hasImageVae; preview=$inv.hasPreviewTae; prompt=$res.kit.llamaReady; tutorials=$res.kit.tutorials.Count; audio=$res.kit.audio.runtime;clone=$res.kit.audio.clone;asr=$res.kit.audio.asr;align=$res.kit.audio.align}
