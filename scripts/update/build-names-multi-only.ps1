[CmdletBinding()]
param([switch]$KeepStage)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
Add-Type -AssemblyName System.IO.Compression.FileSystem

$Root = "C:\Users\Pc\Downloads\projetos\whats"
$Stage = Join-Path $Root ".runtime\names-multi-only-stage"
$Payload = Join-Path $Stage "payload"
$Out = Join-Path $Root "dist-release\updates"
$Artifact = Join-Path $Out "NexoOps-1.0.2-Names-Multi-Only-Repair2.exe"
$Version = "1.0.2-names-multi-only-r2"
$BaseImage = "nexoops/orchestrator:1.0.2-final"
$BuildCheckImage = "nexoops/orchestrator:1.0.2-names-multi-only-r2-buildcheck"
$Apply = Join-Path $Root "scripts\update\apply-names-multi-only.ps1"
$Dockerfile = Join-Path $Root "scripts\update\Dockerfile.orchestrator-names-multi-only"
$Nsis = Join-Path $env:LOCALAPPDATA "electron-builder\Cache\nsis\nsis-3.0.4.1\makensis.exe"
$NsisFile = Join-Path $Root "scripts\update\updater-names-multi-only.nsi"

function Hash([string]$Path) { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() }
function Docker([string[]]$Arguments) {
  $psi = [Diagnostics.ProcessStartInfo]::new()
  $psi.FileName = "docker.exe"
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.Arguments = (($Arguments | ForEach-Object { '"' + ([string]$_).Replace('"','\"') + '"' }) -join ' ')
  $process = [Diagnostics.Process]::new()
  $process.StartInfo = $psi
  if (-not $process.Start()) { throw "Nao foi possivel iniciar o Docker CLI." }
  $stdout = $process.StandardOutput.ReadToEndAsync()
  $stderr = $process.StandardError.ReadToEndAsync()
  $process.WaitForExit()
  $text = (($stdout.Result + [Environment]::NewLine + $stderr.Result).Trim())
  $code = $process.ExitCode
  $process.Dispose()
  if ($code -ne 0) { throw $text }
  return $text
}

if (-not (Test-Path -LiteralPath $Nsis -PathType Leaf)) { throw "makensis não encontrado: $Nsis" }
if (-not (Get-Command docker.exe -ErrorAction SilentlyContinue)) { throw "Docker CLI não encontrado." }
if (Test-Path -LiteralPath $Stage) { Remove-Item -LiteralPath $Stage -Recurse -Force }
if (Test-Path -LiteralPath $Artifact) { Remove-Item -LiteralPath $Artifact -Force }
New-Item -ItemType Directory -Force -Path @(
  $Payload,
  (Join-Path $Payload "orchestrator-context\dist\application"),
  (Join-Path $Payload "orchestrator-context\dist\presentation"),
  (Join-Path $Payload "orchestrator-context\dist\infrastructure\baileys"),
  $Out
) | Out-Null

$Runtime = Join-Path $Root "orchestrator\dist"
$Files = @(
  @{ Source = "application\contact-identity-service.js"; Target = "dist\application\contact-identity-service.js" },
  @{ Source = "application\whatsapp-directory-service.js"; Target = "dist\application\whatsapp-directory-service.js" },
  @{ Source = "application\multi-region-campaign-service.js"; Target = "dist\application\multi-region-campaign-service.js" },
  @{ Source = "..\..\.runtime\base-contact-service.js"; Target = "dist\application\contact-service.js" },
  @{ Source = "..\..\.runtime\base-session-manager.js"; Target = "dist\infrastructure\baileys\session-manager.js" },
  @{ Source = "..\..\.runtime\base-http-api.js"; Target = "dist\presentation\http-api.js" }
)
foreach ($item in $Files) {
  $source = Join-Path $Runtime $item.Source
  $target = Join-Path (Join-Path $Payload "orchestrator-context") $item.Target
  if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw "Artefato ausente: $source" }
  Copy-Item -LiteralPath $source -Destination $target -Force
}
Copy-Item -LiteralPath $Dockerfile -Destination (Join-Path $Payload "orchestrator-context\Dockerfile") -Force

$ContextDir = Join-Path $Payload "orchestrator-context"
$ContextZip = Join-Path $Payload "orchestrator-context.zip"
[IO.Compression.ZipFile]::CreateFromDirectory($ContextDir, $ContextZip, [IO.Compression.CompressionLevel]::Optimal, $false)

$Manifest = [ordered]@{
  product = "Nexo Ops - nomes WhatsApp por slot e envio multi 15+15"
  version = $Version
  baseImage = "nexoops/orchestrator:1.0.2-final"
  targetImage = "nexoops/orchestrator:$Version"
  includesDashboard = $false
  includesAppAsar = $false
  includesDatabase = $false
  includesRedis = $false
  preservesSessions = $true
  correction = "nomes visiveis isolados por instanceId/accountIdentityJid; ate 15 contatos por slot A e ate 15 por slot B em cada regiao"
  files = @($Files.Target)
  sha256 = Hash $ContextZip
  sizeBytes = (Get-Item -LiteralPath $ContextZip).Length
}
[IO.File]::WriteAllText((Join-Path $Payload "manifest.json"), ($Manifest | ConvertTo-Json -Depth 8), [Text.UTF8Encoding]::new($false))

# Build-check only: prove that the surgical overlay is compatible with the
# installed Golden image without changing the running compose project.
Docker @("build", "--progress=plain", "--no-cache", "--pull=false", "--network", "none", "--tag", $BuildCheckImage, "--build-arg", "BASE_IMAGE=$BaseImage", "--file", $Dockerfile, (Join-Path $Payload "orchestrator-context")) | Out-Null
Remove-Item -LiteralPath $ContextDir -Recurse -Force

$PayloadZip = Join-Path $Stage "payload.zip"
[IO.Compression.ZipFile]::CreateFromDirectory($Payload, $PayloadZip, [IO.Compression.CompressionLevel]::Optimal, $false)
& powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File $Apply -PayloadZip $PayloadZip -SelfTest
if ($LASTEXITCODE -ne 0) { throw "Selftest do payload falhou." }

& $Nsis "/V3" "/INPUTCHARSET" "UTF8" "/DOUTPUT_FILE=$Artifact" "/DAPPLY_SCRIPT=$Apply" "/DPAYLOAD_ZIP=$PayloadZip" $NsisFile
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $Artifact -PathType Leaf)) { throw "NSIS não gerou o executável." }

$item = Get-Item -LiteralPath $Artifact
$result = [ordered]@{
  file = $Artifact
  sizeBytes = $item.Length
  sha256 = Hash $Artifact
  version = $Version
  baseImage = $BaseImage
  manifest = $Manifest
  payloadSha256 = Hash $PayloadZip
  dashboardIncluded = $false
  appAsarIncluded = $false
  databaseIncluded = $false
  redisIncluded = $false
  sessionsPreserved = $true
  selftest = "PASS"
}
$result | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath (Join-Path $Out "NexoOps-1.0.2-Names-Multi-Only.validation.json") -Encoding UTF8
Write-Host "EXE=$Artifact"
Write-Host "SIZE=$($item.Length)"
Write-Host "SHA256=$(Hash $Artifact)"
if (-not $KeepStage) { Remove-Item -LiteralPath $Stage -Recurse -Force -ErrorAction SilentlyContinue }
