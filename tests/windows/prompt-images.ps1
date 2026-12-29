param([Parameter(Mandatory)][string]$Reports,[Parameter(Mandatory)][string]$Root,[ValidateRange(1024,65535)][int]$Port=18088)
$ErrorActionPreference='Stop'
$qa=Join-Path $Reports ('chain-'+(Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
New-Item -ItemType Directory -Path $qa | Out-Null
$qa=(Resolve-Path -LiteralPath $qa).Path
$Root=(Resolve-Path -LiteralPath $Root).Path
function Invoke-StudioCommand([string]$Name,[hashtable]$Payload=@{}) {
 Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/invoke/$Name" -Method Post -Body ($Payload | ConvertTo-Json -Compress -Depth 12) -ContentType 'application/json; charset=utf-8' -TimeoutSec 600
}
$info=Invoke-StudioCommand get_kit_status
if($info.rootDir -ne $Root){throw 'WebUI root differs from test directory'}
if(Get-Process llama-server,tela-engine -ErrorAction SilentlyContinue){throw 'GPU services already running. Use an idle test instance.'}
$log="$qa\chain.log"
function Write-Step($s){
 $gpu=(nvidia-smi --query-gpu=memory.free --format=csv,noheader,nounits)
 $llama=(Get-Process llama-server -ErrorAction SilentlyContinue).Id
 "$(Get-Date -Format T) - free $gpu MiB / llama $llama / $s" | Tee-Object -FilePath $log -Append
}
function Invoke-Optimized([string]$kind,[string]$action) {
 $res=Invoke-StudioCommand optimize_prompt @{kind=$kind;action=$action;language='en';prompt='一只红色折纸船漂浮在平静的湖面上，薄雾，清晨逆光，简约构图。'}
 if($res.text.Length -lt 8){throw 'empty AI response'}
 Write-Step "$kind $action $($res.elapsedMs) ms $($res.text.Substring(0,60))"
 $res.text | Set-Content "$qa\$kind.txt"
}
try {
 Write-Step 'start'
 Invoke-Optimized 'video' 'translate'
 foreach($model in 'ideogram','h3_image'){
   $data=@{request=@{mode='generate';model=$model;prompt='A red origami boat on a still blue lake at dawn, soft mist, minimal composition, paper texture.';aspectRatio='1:1';megapixels=0.5;seed=7;secondPass=$false}}
   try {
    $out=Invoke-StudioCommand quick_run_image $data
    $out | ConvertTo-Json -Depth 10 | Set-Content "$qa\$model.json"
    if (!$out.id -or !$out.relPath -or !(Test-Path -LiteralPath (Join-Path $Root $out.relPath)) -or (Get-Process llama-server -ErrorAction SilentlyContinue)) { throw "Missing image or prompt model still active" }
    Write-Step "rendered $model $($out.relPath) id=$($out.id)"
   } catch {Write-Step "error $model $($_.ErrorDetails.Message) $($_.Exception.Message)";throw}
   $st=Invoke-StudioCommand engine_status
   $st.recentLogs | Set-Content "$qa\engine-$model.txt"
   if($model -eq 'ideogram'){Invoke-Optimized 'image' 'polish'}
 }
} finally {
 Invoke-StudioCommand engine_stop | Out-Null
 Write-Step 'stopped'
}
