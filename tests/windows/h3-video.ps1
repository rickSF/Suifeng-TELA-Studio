# Run against an isolated local Web build. Input paths and reports stay outside Git.
param(
    [Parameter(Mandatory)][string]$Root,
    [Parameter(Mandatory)][string]$Reports,
    [Parameter(Mandatory)][string]$ImagePath,
    [string]$Brief='一个女孩跳舞',
    [string]$ExpectedLook,
    [string]$ForbiddenLook,
    [string]$ExpectedAction,
    [string]$ExpectedSetting,
    [string]$ForbiddenSetting,
    [ValidateRange(1024,65535)][int]$Port=18148
)
$ErrorActionPreference='Stop'
$Root=(Resolve-Path -LiteralPath $Root).Path
if (!(Test-Path -LiteralPath (Join-Path $Root '.studio-test-root') -PathType Leaf)) {
    throw 'Use an isolated Studio test root'
}
function Invoke-H3Test([string]$Operation, [hashtable]$Payload=@{}) {
    Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$Port/api/invoke/$Operation" `
        -ContentType 'application/json; charset=utf-8' -TimeoutSec 600 `
        -Body ($Payload | ConvertTo-Json -Depth 10 -Compress)
}
$status=Invoke-H3Test get_kit_status
if ($status.rootDir -ne $Root -or !$status.h3Guides -or !$status.llamaReady -or !$status.llmMmprojPath) {
    throw 'Check the isolated root, H3 guides, local model and matching vision projection'
}
$file=Invoke-H3Test stage_quick_input @{sourcePath=(Resolve-Path -LiteralPath $ImagePath).Path}
$request=@{kind='video';prompt=$Brief;video=@{
    fps=24;durationSec=5;refs=@(@{kind='image';slot=1;path=$file})
}}
$result=Invoke-H3Test optimize_prompt $request
$folder=Join-Path $Reports ('h3-vision-'+(Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
New-Item -ItemType Directory -Path $folder | Out-Null
$result.text | Set-Content -LiteralPath (Join-Path $folder 'result.txt') -Encoding utf8
$names=[regex]::Matches($result.text,'(?m)^([a-z_]+):') | ForEach-Object { $_.Groups[1].Value }
if (($names -join ',') -cne 'subject_definitions,summary,retention_analysis,detailed_description,overall_soundscape,non_diegetic_music') {
    throw 'Unexpected H3 sections'
}
if ([regex]::Matches($result.text,'<Picture 1>').Count -ne 1 -or
    $result.text -notmatch '(?s)detailed_description:.*\[Shot 1\].*<Subject 1>' -or
    $result.text -match '<(?:Picture|Subject) (?!1>)\d+>|<(?:Audio|Video) \d+>') {
    throw 'Incorrect image or subject binding'
}
if ($ExpectedLook -and ($result.text -split 'summary:')[0] -notmatch $ExpectedLook) {
    throw 'Check visual recognition against the test picture'
}
if ($ForbiddenLook -and $result.text -match $ForbiddenLook) {
    throw 'A conflicting appearance survived the rewrite'
}
$detail=(($result.text -split 'detailed_description:')[1] -split 'overall_soundscape:')[0]
if (($ExpectedAction -and $detail -notmatch $ExpectedAction) -or
    ($ExpectedSetting -and $detail -notmatch $ExpectedSetting) -or
    ($ForbiddenSetting -and $result.text -match $ForbiddenSetting)) {
    throw 'Check action and location in the story against the brief'
}
[pscustomobject]@{mode='Ref2VA'; sections=$names.Count; model=$result.model; elapsedMs=$result.elapsedMs; report=$folder}
