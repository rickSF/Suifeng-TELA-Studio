param(
 [string]$Root=(Join-Path (Split-Path $PSScriptRoot) 'configs'),
 [string]$Proxy,
 [string]$ReportDir=(Join-Path (Split-Path $PSScriptRoot) 'reports')
)
$ErrorActionPreference='Stop'
$versions=Get-Content -LiteralPath (Join-Path $Root 'versions.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$params=@{Headers=@{'User-Agent'='TELA-Studio-maintenance'; Accept='application/vnd.github+json'}; TimeoutSec=14}
if ($Proxy) { $params.Proxy=$Proxy }
$rows=foreach ($key in 'telaEngine','telaStudio','telaDesktop') {
  $item=$versions.components.$key
  $url=$item.upstream.TrimEnd('/')
  $repo=([uri]$url).AbsolutePath.Trim('/')
  $studio=$key -eq 'telaStudio'
  $base=if($studio){ $item.upstreamCommit }else{ $item.version }
  $endpoint=if($studio){'commits/main'}else{'releases/latest'}
  $row=[ordered]@{component=$repo; baseline=$base; remote=$null; status='未知'; date=$null; details=$url; error=$null}
  try {
    $data=Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/$endpoint" @params
    if ($studio) {
      if (!$base -or $data.sha -notmatch '^[a-f0-9]{40}$') {throw '提交标识缺失'}
      $row.remote=$data.sha
      $row.date=$data.commit.committer.date
      $row.details="$url/compare/$base...main"
      if ($base -eq $data.sha) {$row.status='一致'} else {$row.status='需比对'}
    } else {
      $row.remote=$data.tag_name -replace '^[vV]',''
      $row.date=$data.published_at
      $row.details=$data.html_url
      if (!$row.remote) {throw '未获取发布版本'}
      if ($base -eq $row.remote) {$row.status='一致'}
      elseif ([version]$row.remote -gt [version]$base) {$row.status='有更新'}
      else {$row.status='需比对，禁止自动降级'}
    }
  } catch { $row.error=$_.Exception.Message }
  [pscustomobject]$row
}
New-Item -ItemType Directory -Path $ReportDir -Force | Out-Null
$stamp=Get-Date -Format 'yyyyMMdd-HHmmss'
[ordered]@{checkedAt=(Get-Date -Format o); components=@($rows)} | ConvertTo-Json -Depth 5 | Set-Content -Encoding UTF8 -LiteralPath (Join-Path $ReportDir "upstreams-$stamp.json")
$rows | Format-List component,baseline,remote,status,details,error
if ($rows.status -contains '未知') {exit 2}
if ($rows.status -ne '一致') {exit 1}
exit 0
