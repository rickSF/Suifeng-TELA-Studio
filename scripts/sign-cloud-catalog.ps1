# Windows maintainer only. Key material is never passed via arguments, environment or files in the bundle.
[CmdletBinding(DefaultParameterSetName='Sign')]
param(
 [Parameter(Mandatory,ParameterSetName='Init')][switch]$Init,
 [Parameter(Mandatory,ParameterSetName='Sign')][string]$InputFile,
 [Parameter(Mandatory,ParameterSetName='Sign')][string]$OutputFile
)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$keyDir=Join-Path $env:LOCALAPPDATA 'Suifeng\CatalogSigning'
$file=Join-Path $keyDir 'v12.dpapi'
$node=(Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$tool=Join-Path $PSScriptRoot 'sign-cloud-catalog.cjs'
$scope=[Security.Cryptography.DataProtectionScope]::CurrentUser
if ($Init) {
  if(Test-Path -LiteralPath $file){throw 'Existing signing key. Refusing to overwrite.'}
  $pair=& $node $tool init | ConvertFrom-Json
  if ($LASTEXITCODE -or !$pair.pub -or !$pair.pkcs8){throw 'Key generation failed.'}
  $key=[Convert]::FromBase64String($pair.pkcs8)
  try {
    $sealed=[Security.Cryptography.ProtectedData]::Protect($key,$null,$scope)
    [IO.Directory]::CreateDirectory($keyDir) | Out-Null
    $out=[IO.File]::Open($file,[IO.FileMode]::CreateNew)
    try {$out.Write($sealed,0,$sealed.Length)} finally {$out.Dispose()}
    Write-Output $pair.pub
  } finally { [Array]::Clear($key,0,$key.Length); $pair=$null }
  exit 0
}
$cfg=Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\src\shared\cloud-release.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$key=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($file),$null,$scope)
try {
  [Convert]::ToBase64String($key) | & $node $tool sign $cfg.publicKey $InputFile $OutputFile
  if ($LASTEXITCODE) {throw 'Catalog signing failed.'}
} finally { [Array]::Clear($key,0,$key.Length) }
