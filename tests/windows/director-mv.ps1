param([Parameter(Mandatory)][string]$Root,[Parameter(Mandatory)][string]$Reports,[Parameter(Mandatory)][string]$ReferencePath,[int]$Port=18139)
$ErrorActionPreference='Stop'
$mvroot=(Resolve-Path -LiteralPath $Root).Path
if (!(Test-Path -LiteralPath (Join-Path $mvroot '.studio-test-root') -PathType Leaf)){throw '请提供隔离测试目录'}
$work=Join-Path $Reports ('director-mv-'+(Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
New-Item -ItemType Directory -Path $work | Out-Null
& "$mvroot\ffmpeg\ffmpeg.exe" -v error -nostdin -i $ReferencePath -t 1.65 -ac 1 -ar 16000 "$work\short.wav"
if($LASTEXITCODE){throw 'Missing input'}

function Invoke-DirectorCheck([string]$Command,[hashtable]$Body=@{}){
 try { Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$port/api/invoke/$Command" -ContentType 'application/json; charset=utf-8' -Body ($Body |ConvertTo-Json -Compress -Depth 30) -TimeoutSec 1200 }
 catch { Write-Error "$Command $($_.Exception.Message) $($_.ErrorDetails.Message)" }
}

$kit=Invoke-DirectorCheck get_kit_status
if($kit.rootDir -ne $mvroot -or !$kit.llamaReady){throw 'wrong root or model'}
$inputAudio=Invoke-DirectorCheck stage_quick_input @{sourcePath="$work\short.wav"}
"AI at $(Get-Date -Format s)"
$proj=Invoke-DirectorCheck create_mv_project @{request=@{source=$inputAudio;layout='16:9';pace=2;idea='晨雾中的湖面，红色折纸小船漂过芦苇，阳光穿透薄雾。保持小船和柔和晨光一致，先远景再特写。';title='MV 测试 · 晨光'}}
$proj|ConvertTo-Json -Depth 30|Set-Content "$work\plan.json" -Encoding utf8
if(!$proj.syncToAudio -or $proj.shots.Count -ne 2 -or !$proj.videoTrackMuted -or $proj.audioTracks[0].clips.Count -ne 1){throw 'bad project'}
$proj.shots | Select-Object title,prompt,durationSec |ConvertTo-Json
$proj=Invoke-DirectorCheck get_project @{projectId=$proj.id}
if(Get-Process llama-server -ErrorAction SilentlyContinue|Where-Object Path -like "$mvroot\*"){throw 'llama active'}

"render at $(Get-Date -Format s)"
$rendered=Invoke-DirectorCheck run_director_batch @{projectId=$proj.id;shotIds=@($proj.shots.id)}
$rendered | ConvertTo-Json -Depth 30 |Set-Content "$work\rendered.json" -Encoding utf8
foreach($s in $rendered.shots){if(!$s.activeTakeId -or $s.takes.Count -ne 1){throw 'missing take'}; $s | Select-Object title,durationSec,trimEndSec,activeTakeId | ConvertTo-Json}
$movie=Invoke-DirectorCheck export_project_movie @{projectId=$proj.id;scaleMode='native';muteAudio=$false}
"movie=$movie"
$path=if([IO.Path]::IsPathRooted($movie)){$movie}else{Join-Path $mvroot $movie}
$probe=& "$mvroot\ffmpeg\ffprobe.exe" -v error -show_entries "stream=codec_name,width,height,duration,nb_frames" -of json $path |ConvertFrom-Json
$probe | ConvertTo-Json -Depth 4 | Tee-Object "$work\probe.json"
if($probe.streams.Count -ne 2 -or $probe.streams[0].codec_name -ne 'h264' -or $probe.streams[1].codec_name -ne 'aac' -or [Math]::Abs([double]$probe.streams[0].duration-1.65) -gt 0.05){throw 'duration mismatch'}
'MV director passed'
