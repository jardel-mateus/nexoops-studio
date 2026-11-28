[CmdletBinding()]
param([switch]$KeepStage)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
Add-Type -AssemblyName System.IO.Compression.FileSystem

$Root = "C:\Users\Pc\Downloads\projetos\whats"
$Stage = Join-Path $Root ".runtime\whatsapp-names-multi-fix-stage"
$Payload = Join-Path $Stage "payload"
$Out = Join-Path $Root "dist-release\updates"
$Artifact = Join-Path $Out "NexoOps-1.0.2-WhatsApp-Names-Multi-Fix.exe"
$Version = "1.0.2-whatsapp-visible-names-multi"
$Apply = Join-Path $Root "scripts\update\apply-whatsapp-visible-names.ps1"
$Nsis = Join-Path $env:LOCALAPPDATA "electron-builder\Cache\nsis\nsis-3.0.4.1\makensis.exe"
$NsisFile = Join-Path $Root "scripts\update\updater-whatsapp-names-multi-fix.nsi"
function Hash([string]$Path) { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() }
if (-not (Test-Path -LiteralPath $Nsis -PathType Leaf)) { throw "makensis não encontrado: $Nsis" }
if (Test-Path -LiteralPath $Stage) { Remove-Item -LiteralPath $Stage -Recurse -Force }
if (Test-Path -LiteralPath $Artifact) { Remove-Item -LiteralPath $Artifact -Force }
New-Item -ItemType Directory -Force -Path @(
  $Payload,
  (Join-Path $Payload "orchestrator-context\dist\application"),
  (Join-Path $Payload "orchestrator-context\dist\infrastructure\baileys"),
  (Join-Path $Payload "orchestrator-context\dist\infrastructure\prisma"),
  (Join-Path $Payload "orchestrator-context\dist\presentation"),
  $Out
) | Out-Null

$runtime = Join-Path $Root "orchestrator\dist"
$files = @(
  @{ source = "application\contact-identity-service.js"; target = "dist\application\contact-identity-service.js" },
  @{ source = "application\inbox-service.js"; target = "dist\application\inbox-service.js" },
  @{ source = "application\multi-region-campaign-service.js"; target = "dist\application\multi-region-campaign-service.js" },
  @{ source = "application\whatsapp-directory-service.js"; target = "dist\application\whatsapp-directory-service.js" },
  @{ source = "application\notification-service.js"; target = "dist\application\notification-service.js" },
  @{ source = "infrastructure\baileys\session-manager.js"; target = "dist\infrastructure\baileys\session-manager.js" },
  @{ source = "infrastructure\prisma\auth-state-repository.js"; target = "dist\infrastructure\prisma\auth-state-repository.js" },
  @{ source = "presentation\http-api.js"; target = "dist\presentation\http-api.js" }
)
foreach ($item in $files) {
  $source = Join-Path $runtime $item.source
  $target = Join-Path (Join-Path $Payload "orchestrator-context") $item.target
  if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw "Artefato ausente: $source" }
  Copy-Item -LiteralPath $source -Destination $target -Force
}
Copy-Item -LiteralPath (Join-Path $Root "scripts\update\Dockerfile.orchestrator-whatsapp-visible-names") -Destination (Join-Path $Payload "orchestrator-context\Dockerfile") -Force
$contextZip = Join-Path $Payload "orchestrator-context.zip"
[IO.Compression.ZipFile]::CreateFromDirectory((Join-Path $Payload "orchestrator-context"), $contextZip, [IO.Compression.CompressionLevel]::Optimal, $false)
Remove-Item -LiteralPath (Join-Path $Payload "orchestrator-context") -Recurse -Force
$manifest = [ordered]@{
  product = "Nexo Ops WhatsApp names and multi-send"
  version = $Version
  baseImage = "active orchestrator image detected by installer"
  includesDashboard = $false
  includesAppAsar = $false
  includesDatabase = $false
  includesRedis = $false
  preservesSessions = $true
  correction = "slot-scoped WhatsApp visible names; multi-region delivery and recovery for all selected targets"
  files = $files.target
  sha256 = Hash $contextZip
  sizeBytes = (Get-Item -LiteralPath $contextZip).Length
}
[IO.File]::WriteAllText((Join-Path $Payload "manifest.json"), ($manifest | ConvertTo-Json -Depth 8), [Text.UTF8Encoding]::new($false))
$payloadZip = Join-Path $Stage "payload.zip"
[IO.Compression.ZipFile]::CreateFromDirectory($Payload, $payloadZip, [IO.Compression.CompressionLevel]::Optimal, $false)
& powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File $Apply -PayloadZip $payloadZip -SelfTest
if ($LASTEXITCODE -ne 0) { throw "Selftest do payload falhou." }
& $Nsis "/V3" "/INPUTCHARSET" "UTF8" "/DOUTPUT_FILE=$Artifact" "/DAPPLY_SCRIPT=$Apply" "/DPAYLOAD_ZIP=$payloadZip" $NsisFile
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $Artifact -PathType Leaf)) { throw "NSIS não gerou o executável." }
$item = Get-Item -LiteralPath $Artifact
$result = [ordered]@{
  file = $Artifact
  sizeBytes = $item.Length
  sha256 = Hash $Artifact
  version = $Version
  manifest = $manifest
  payloadSha256 = Hash $payloadZip
  dashboardIncluded = $false
  appAsarIncluded = $false
  databaseIncluded = $false
  redisIncluded = $false
  sessionsPreserved = $true
  selftest = "PASS"
}
$result | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath (Join-Path $Out "NexoOps-1.0.2-WhatsApp-Names-Multi-Fix.validation.json") -Encoding UTF8
Write-Host "EXE=$Artifact"
Write-Host "SIZE=$($item.Length)"
$artifactHash = Hash $Artifact
Write-Host "SHA256=$artifactHash"
if (-not $KeepStage) { Remove-Item -LiteralPath $Stage -Recurse -Force -ErrorAction SilentlyContinue }
