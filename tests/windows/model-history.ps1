# Read-only checks against a private test WebUI. The fixture contains two ledger
# entries for a single quick video and one independent image, with prompts redacted.
param(
 [Parameter(Mandatory)][string]$Root,
 [Parameter(Mandatory)][string]$Reports,
 [ValidateRange(1024,65535)][int]$Port=18122,
 [switch]$Minimal
)
$ErrorActionPreference='Stop'
function Invoke-TestQuery([string]$Method) {
 Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/invoke/$Method" -Method Post -Body '{}' -ContentType 'application/json; charset=utf-8' -TimeoutSec 30
}
$kit=Invoke-TestQuery get_kit_status
if ($kit.rootDir -ne (Resolve-Path -LiteralPath $Root).Path){throw 'Unexpected instance'}
$packs=Invoke-TestQuery list_model_packs
$history=Invoke-TestQuery list_generation_history
if ($kit.quarkUrl -ne 'https://pan.quark.cn/s/8d8d11832367' -or !$packs.Count) {throw 'Missing links or catalog'}
$catalog=foreach($id in 'video_core_int4','video_core_int8','video_fl2va_int8','video_fl2va_int4','image_h3_16mp_int4','image_h3_16mp_int8','image_ideogram_int8'){
 $pack=$packs | Where-Object id -eq $id
 if (!$pack){throw "Missing pack $id"}
 $pending=@($pack.files | Where-Object {!$_.installed -and !$_.reusableName})
 $reuse=@($pack.files | Where-Object reusableName)
 if ($Minimal) {
   if (!$pending.Count -or $reuse.Count) {throw "Unexpected external weights $id"}
 } elseif ($pending.Count -or $pack.recommended) {throw "Unexpected recommendation or download for $id"}
 if (!$Minimal -and $id -like 'video_core_*' -and $pack.files[0].reusableName -notlike '*hybrid_fl2va_ref2va*'){throw 'Hybrid not recognized'}
 [pscustomobject]@{id=$id;pending=$pending.Count;reused=@($reuse | ForEach-Object {$_.reusableName});exact=@($pack.files | Where-Object installed).Count}
}
if ($Minimal) {
 if ($history.total -ne 0){throw 'Expected empty release history'}
} else {
 if($history.videoCount -ne 1 -or $history.imageCount -ne 1 -or $history.total -ne 2){throw 'Fixture history count mismatch'}
 $item=$history.items | Where-Object mediaKind -eq 'video'
 if ($item.extraParams.backfilled -or !$item.sampler -or !$item.quickItemId -or !$item.frames){throw 'Detailed video parameters lost'}
}
$summary=[ordered]@{port=$Port;minimal=[bool]$Minimal;videos=$history.videoCount;images=$history.imageCount;catalog=$catalog;quark=$kit.quarkUrl}
$summary | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $Reports "model-history-$Port.json") -Encoding utf8
$catalog | Format-Table
"OK $($history.videoCount) videos / $($history.imageCount) images"
