[CmdletBinding()]
param([switch]$SkipBuild,[switch]$KeepStage)
$ErrorActionPreference="Stop"
$ProgressPreference="SilentlyContinue"
Add-Type -AssemblyName System.IO.Compression.FileSystem
$Root="C:\Users\Pc\Downloads\projetos\whats"
$Stage=Join-Path $Root ".runtime\final-contact-account-isolation-stage"
$Payload=Join-Path $Stage "payload"
$Out=Join-Path $Root "dist-release\updates"
$Artifact=Join-Path $Out "NexoOps-1.0.2-Final-Contact-Account-Isolation.exe"
$Version="1.0.2-final-contact-account-isolation"
$Apply=Join-Path $PSScriptRoot "apply-final-contact-account-isolation.ps1"
$Nsis=Join-Path $env:LOCALAPPDATA "electron-builder\Cache\nsis\nsis-3.0.4.1\makensis.exe"
$NsisFile=Join-Path $PSScriptRoot "updater-final-contact-account-isolation.nsi"
function Hash([string]$p){(Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant()}
if(Test-Path $Stage){Remove-Item $Stage -Recurse -Force}
New-Item -ItemType Directory -Force -Path @($Payload,(Join-Path $Payload "orchestrator-context\dist"),$Out)|Out-Null
if(!$SkipBuild){& npm --prefix (Join-Path $Root "orchestrator") run build;if($LASTEXITCODE){throw "Build orchestrator falhou"}}
$orch=Join-Path $Payload "orchestrator-context"
Copy-Item (Join-Path $Root "orchestrator\dist\*") (Join-Path $orch "dist") -Recurse -Force
Copy-Item (Join-Path $Root "orchestrator\node_modules\.prisma\client") (Join-Path $orch "prisma-client") -Recurse -Force
Copy-Item (Join-Path $Root "orchestrator\prisma\schema.prisma") (Join-Path $orch "schema.prisma") -Force
Copy-Item (Join-Path $Root "scripts\update\Dockerfile.final-contact-account-isolation.orchestrator") (Join-Path $orch "Dockerfile") -Force
[IO.Compression.ZipFile]::CreateFromDirectory($orch,(Join-Path $Payload "orchestrator-context.zip"),[IO.Compression.CompressionLevel]::Optimal,$false)
Remove-Item $orch -Recurse -Force
$files=[ordered]@{}
$p=Join-Path $Payload "orchestrator-context.zip"
$files["orchestrator-context.zip"]=[ordered]@{sha256=(Hash $p);sizeBytes=(Get-Item $p).Length}
$m=[ordered]@{
  product="Nexo Ops"
  version=$Version
  baseOrchestrator="nexoops/orchestrator:1.0.2-final"
  baseOrchestratorId="sha256:d988baa77934ee2"
  baseDashboardId="sha256:f7dbc821ff19b"
  includesDashboard=$false
  includesPostgres=$false
  includesRedis=$false
  includesAppAsar=$false
  databaseSchemaChanged=$false
  preservesVolumesAndSessions=$true
  correction="AccountContactIdentity and WhatsAppContact names are scoped by instanceId and accountIdentityJid/sourceAccountJid; Contact.firstName is never a fallback for connected WHATSAPP_SYNC identities; no reconciliation"
  files=$files
  builtAt=[DateTime]::UtcNow.ToString("o")
}
[IO.File]::WriteAllText((Join-Path $Payload "final-contact-account-isolation-manifest.json"),($m|ConvertTo-Json -Depth 8),[Text.UTF8Encoding]::new($false))
$Zip=Join-Path $Stage "payload.zip"
[IO.Compression.ZipFile]::CreateFromDirectory($Payload,$Zip,[IO.Compression.CompressionLevel]::Optimal,$false)
& powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File $Apply -PayloadZip $Zip -SelfTest
if($LASTEXITCODE){throw "Selftest falhou"}
if(Test-Path $Artifact){Remove-Item $Artifact -Force}
& $Nsis "/V3" "/INPUTCHARSET" "UTF8" "/DOUTPUT_FILE=$Artifact" "/DAPPLY_SCRIPT=$Apply" "/DPAYLOAD_ZIP=$Zip" $NsisFile
if($LASTEXITCODE){throw "NSIS falhou"}
$item=Get-Item $Artifact
[ordered]@{file=$Artifact;sizeBytes=$item.Length;sha256=(Hash $Artifact);version=$Version;manifest=$m}|ConvertTo-Json -Depth 8|Set-Content (Join-Path $Out "NexoOps-1.0.2-Final-Contact-Account-Isolation.validation.json") -Encoding UTF8
Write-Host "EXE=$Artifact"
Write-Host "SIZE=$($item.Length)"
Write-Host "SHA256=$((Hash $Artifact))"
if(!$KeepStage){Remove-Item $Stage -Recurse -Force -ErrorAction SilentlyContinue}
