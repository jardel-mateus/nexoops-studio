[CmdletBinding()]
param([switch]$SkipBuild, [switch]$KeepStage)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
Add-Type -AssemblyName System.IO.Compression.FileSystem

$Root = "C:\Users\Pc\Downloads\projetos\whats"
$Stage = Join-Path $Root ".runtime\conversations-stability-fix-stage"
$Payload = Join-Path $Stage "payload"
$Out = Join-Path $Root "dist-release\updates"
$Artifact = Join-Path $Out "NexoOps-1.0.2-Conversations-Stability-Fix.exe"
$Version = "1.0.2-conversations-stability-fix"
$Apply = Join-Path $PSScriptRoot "apply-conversations-stability-fix.ps1"
$Nsis = Join-Path $env:LOCALAPPDATA "electron-builder\Cache\nsis\nsis-3.0.4.1\makensis.exe"
$NsisFile = Join-Path $PSScriptRoot "updater-conversations-stability-fix.nsi"

function Hash([string]$Path) { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() }
function Step([string]$Name, [scriptblock]$Action) {
  Write-Host "== $Name ==" -ForegroundColor Cyan
  & $Action
  if ($LASTEXITCODE -ne 0) { throw "$Name falhou com código $LASTEXITCODE" }
}

if (-not (Test-Path $Nsis -PathType Leaf)) { throw "makensis não encontrado: $Nsis" }
if (Test-Path $Stage) { Remove-Item $Stage -Recurse -Force }
if (Test-Path $Artifact) { Remove-Item $Artifact -Force }

$orchContext = Join-Path $Payload "orchestrator-context"
$dashContext = Join-Path $Payload "dashboard-context"
New-Item -ItemType Directory -Force -Path @((Join-Path $orchContext "dist"), (Join-Path $orchContext "prisma-client"), (Join-Path $dashContext "dist"), $Out) | Out-Null

try {
  if (-not $SkipBuild) {
    Step "Build Dashboard" { npm --prefix $Root run build }
    Step "Build Orchestrator" { npm --prefix (Join-Path $Root "orchestrator") run build }
  }

  # dist também guarda executáveis antigos em dist\*.exe; eles nunca fazem parte do Dashboard.
  $dashDist = Join-Path $dashContext "dist"
  New-Item -ItemType Directory -Force -Path $dashDist | Out-Null
  Get-ChildItem (Join-Path $Root "dist") -Force | Where-Object { $_.Name -notlike "*.exe" } | ForEach-Object {
    Copy-Item $_.FullName (Join-Path $dashDist $_.Name) -Recurse -Force
  }
  Copy-Item (Join-Path $Root "orchestrator\dist\*") (Join-Path $orchContext "dist") -Recurse -Force
  Copy-Item (Join-Path $Root "orchestrator\node_modules\.prisma\client") (Join-Path $orchContext "prisma-client") -Recurse -Force
  Copy-Item (Join-Path $Root "orchestrator\prisma\schema.prisma") (Join-Path $orchContext "schema.prisma") -Force
  Copy-Item (Join-Path $PSScriptRoot "Dockerfile.dashboard-conversations-stability-fix") (Join-Path $dashContext "Dockerfile") -Force
  Copy-Item (Join-Path $PSScriptRoot "Dockerfile.orchestrator-conversations-stability-fix") (Join-Path $orchContext "Dockerfile") -Force

  $orchZip = Join-Path $Payload "orchestrator-context.zip"
  $dashZip = Join-Path $Payload "dashboard-context.zip"
  [IO.Compression.ZipFile]::CreateFromDirectory($orchContext, $orchZip, [IO.Compression.CompressionLevel]::Optimal, $false)
  [IO.Compression.ZipFile]::CreateFromDirectory($dashContext, $dashZip, [IO.Compression.CompressionLevel]::Optimal, $false)
  Remove-Item $orchContext, $dashContext -Recurse -Force

  $files = [ordered]@{}
  foreach ($name in @("orchestrator-context.zip", "dashboard-context.zip")) {
    $file = Join-Path $Payload $name
    $files[$name] = [ordered]@{ sha256 = Hash $file; sizeBytes = (Get-Item $file).Length }
  }
  $manifest = [ordered]@{
    product = "Nexo Ops Conversations Stability Fix"
    version = $Version
    baseDashboard = "nexoops/dashboard:1.0.2-final"
    baseOrchestrator = "nexoops/orchestrator:1.0.2-final-contact-account-isolation"
    builtAt = [DateTime]::UtcNow.ToString("o")
    databaseSchemaChanged = $false
    includesDashboard = $true
    includesOrchestrator = $true
    includesPostgres = $false
    includesRedis = $false
    includesAppAsar = $false
    preservesVolumesAndSessions = $true
    files = $files
    correction = "Private conversation filtering, disconnected read-only identity fallback, partial endpoint reconciliation and stable conversation rendering"
  }
  [IO.File]::WriteAllText((Join-Path $Payload "conversations-stability-fix-manifest.json"), ($manifest | ConvertTo-Json -Depth 8), [Text.UTF8Encoding]::new($false))
  $payloadZip = Join-Path $Stage "conversations-stability-fix-payload.zip"
  [IO.Compression.ZipFile]::CreateFromDirectory($Payload, $payloadZip, [IO.Compression.CompressionLevel]::Optimal, $false)

  Step "Selftest do payload" { & powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File $Apply -PayloadZip $payloadZip -SelfTest }
  Step "Compilação NSIS" { & $Nsis "/V3" "/INPUTCHARSET" "UTF8" "/DOUTPUT_FILE=$Artifact" "/DAPPLY_SCRIPT=$Apply" "/DPAYLOAD_ZIP=$payloadZip" $NsisFile }
  if (-not (Test-Path $Artifact -PathType Leaf)) { throw "NSIS não gerou o executável." }
  $item = Get-Item $Artifact
  $result = [ordered]@{ file = $Artifact; sizeBytes = $item.Length; sha256 = Hash $Artifact; version = $Version; manifest = $manifest }
  $result | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $Out "NexoOps-1.0.2-Conversations-Stability-Fix.validation.json") -Encoding UTF8
  Write-Host "EXE=$Artifact"
  Write-Host "SIZE=$($item.Length)"
  Write-Host "SHA256=$((Hash $Artifact))"
}
finally {
  if (-not $KeepStage -and (Test-Path $Stage)) { Remove-Item $Stage -Recurse -Force -ErrorAction SilentlyContinue }
}
