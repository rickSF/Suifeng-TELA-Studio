param([Parameter(Mandatory)][string]$Root,[Parameter(Mandatory)][string]$ReferencePath,[ValidateRange(1024,65535)][int]$Port=18126)
$ErrorActionPreference='Stop'
$test=(Resolve-Path -LiteralPath $Root).Path
$ref=(Resolve-Path -LiteralPath $ReferencePath).Path
if (!(Test-Path -LiteralPath (Join-Path $test '.studio-test-root') -PathType Leaf)){throw '请提供隔离测试目录'}
function Invoke-StudioTest([string]$Op, [hashtable]$Body=@{}){
 Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/invoke/$Op" -Method Post -Body ($Body | ConvertTo-Json -Depth 6 -Compress) -ContentType 'application/json; charset=utf-8' -TimeoutSec 300
}
if(Test-Path "$test\TelaDesktop"){throw 'unexpected runtime'}
$kit=Invoke-StudioTest 'get_kit_status'
if($kit.rootDir -ne $test -or !$kit.audio.clone -or !$kit.audio.asr -or !$kit.audio.align){throw 'kit mismatch'}
$staged=Invoke-StudioTest stage_quick_input @{sourcePath=$ref}
if(!$staged){throw 'staging failed'}
$voice=Invoke-StudioTest run_studio_media @{request=@{action='clone';source=$staged;text='早上好，红色的小纸船正在湖面上慢慢漂动。'}}
$voice|ConvertTo-Json
$words=Invoke-StudioTest run_studio_media @{request=@{action='asr';source=$voice.file}}
$words|ConvertTo-Json
if(!$words.subtitle -or !(Select-String -LiteralPath "$test\$($words.subtitle)" -Pattern '-->' -Quiet)){throw 'SRT not written'}
Get-Content -LiteralPath "$test\$($words.subtitle)"
$list=Invoke-StudioTest list_studio_media
if ($voice.file -notin $list.file -or $words.file -notin $list.file){throw 'missing audio result'}
'Audio E2E passed'
