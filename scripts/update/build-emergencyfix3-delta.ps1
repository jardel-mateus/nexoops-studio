[CmdletBinding()]
param([switch]$SkipBuild, [switch]$KeepStage)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
Add-Type -AssemblyName System.IO.Compression.FileSystem
$Root = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot "..\.."))
$DesktopRoot = "C:\Users\Pc\Downloads\projetos\NexoOps-Desktop"
$DesktopSource = Join-Path $DesktopRoot "work-hotfix1-delta-fix\desktop"
$ElectronBuilderCli = Join-Path $DesktopSource "node_modules\electron-builder\out\cli\cli.js"
$Out = Join-Path $DesktopRoot "dist-release\updates"
$Artifact = Join-Path $Out "NexoOps-1.0.2-EmergencyFix3.exe"
$Version = "1.0.2-emergencyfix3"
$Nsis = Join-Path $env:LOCALAPPDATA "electron-builder\Cache\nsis\nsis-3.0.4.1\makensis.exe"
$PowerShell = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
$Apply = Join-Path $PSScriptRoot "apply-emergencyfix3-delta.ps1"
$NsisFile = Join-Path $PSScriptRoot "updater-emergencyfix3.nsi"
$stage = Join-Path $Root ".runtime\emergencyfix3-delta-stage"

function Hash([string]$Path) {
  $algorithm = [Security.Cryptography.SHA256]::Create()
  $stream = [IO.File]::OpenRead($Path)
  try { return ([BitConverter]::ToString($algorithm.ComputeHash($stream))).Replace('-', '').ToLowerInvariant() }
  finally { $stream.Dispose(); $algorithm.Dispose() }
}
function Step([string]$Name, [scriptblock]$Action) {
  Write-Host "== $Name ==" -ForegroundColor Cyan
  & $Action
  if ($LASTEXITCODE -ne 0) { throw "$Name falhou com código $LASTEXITCODE" }
}

if (-not (Test-Path $Nsis -PathType Leaf)) { throw "makensis não encontrado: $Nsis" }
if (-not (Test-Path $DesktopSource -PathType Container)) { throw "Fonte do Desktop não encontrada: $DesktopSource" }
if (-not (Test-Path (Join-Path $Root "dist") -PathType Container)) { throw "Dashboard dist ausente." }
if (-not (Test-Path (Join-Path $Root "orchestrator\dist") -PathType Container)) { throw "Orchestrator dist ausente." }
if (-not (Test-Path $Apply -PathType Leaf)) { throw "Updater ausente: $Apply" }

New-Item -ItemType Directory -Force -Path $Out | Out-Null
if (Test-Path $Artifact) { Remove-Item -LiteralPath $Artifact -Force }
if (Test-Path $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
$payload = Join-Path $stage "payload"
$desktopStage = Join-Path $stage "desktop-shell"
$desktopOutput = Join-Path $stage "desktop-dist"
  $orchContext = Join-Path $payload "orchestrator-context"
  $dashContext = Join-Path $payload "dashboard-context"
  New-Item -ItemType Directory -Force -Path (Join-Path $orchContext "dist"), (Join-Path $orchContext "prisma\migrations\20261009000100_inbox_favorites"), (Join-Path $orchContext "prisma\migrations\20261009000200_inbox_message_actions"), (Join-Path $orchContext "prisma-client"), (Join-Path $dashContext "dist"), $desktopStage, $desktopOutput | Out-Null

try {
  if (-not $SkipBuild) {
    Step "Build dashboard" { npm --prefix $Root run build }
    Step "Build orchestrator" { npm --prefix (Join-Path $Root "orchestrator") run build }
  }
  if (-not (Test-Path $ElectronBuilderCli -PathType Leaf)) { throw "electron-builder ausente: $ElectronBuilderCli" }
  foreach ($desktopFile in @("main.mjs", "preload.mjs", "splash.html", "nexo.ico")) {
    Copy-Item -LiteralPath (Join-Path $DesktopSource $desktopFile) -Destination (Join-Path $desktopStage $desktopFile) -Force
  }
  $desktopPackage = Get-Content -Raw (Join-Path $DesktopSource "package.json") | ConvertFrom-Json
  $desktopPackage.build.extraResources = @()
  $desktopPackage.build.directories.output = "../desktop-dist"
  $desktopPackage.devDependencies.electron = "38.3.0"
  $desktopPackage.build | Add-Member -NotePropertyName electronVersion -NotePropertyValue "38.3.0" -Force
  [IO.File]::WriteAllText((Join-Path $desktopStage "package.json"), ($desktopPackage | ConvertTo-Json -Depth 20), [Text.UTF8Encoding]::new($false))
  $desktopMain = Get-Content -Raw (Join-Path $desktopStage "main.mjs")
  $desktopMain = $desktopMain.Replace('const defaultImageVersion = "1.0.2-hotfix1-delta";', 'const defaultImageVersion = "1.0.2-emergencyfix3";')
  [IO.File]::WriteAllText((Join-Path $desktopStage "main.mjs"), $desktopMain, [Text.UTF8Encoding]::new($false))
  Step "Build app.asar EmergencyFix3" { & node $ElectronBuilderCli --projectDir $desktopStage --win --x64 --dir }
  $appAsar = Join-Path $desktopOutput "win-unpacked\resources\app.asar"
  if (-not (Test-Path $appAsar -PathType Leaf)) { throw "app.asar EmergencyFix3 não foi gerado." }
  Copy-Item -LiteralPath $appAsar -Destination (Join-Path $payload "app.asar") -Force
  Get-ChildItem -LiteralPath (Join-Path $Root "orchestrator\dist") -Force | Copy-Item -Destination (Join-Path $orchContext "dist") -Recurse -Force
  Copy-Item -LiteralPath (Join-Path $Root "orchestrator\prisma\migrations\20261009000100_inbox_favorites\migration.sql") -Destination (Join-Path $orchContext "prisma\migrations\20261009000100_inbox_favorites\migration.sql") -Force
  Copy-Item -LiteralPath (Join-Path $Root "orchestrator\prisma\migrations\20261009000200_inbox_message_actions\migration.sql") -Destination (Join-Path $orchContext "prisma\migrations\20261009000200_inbox_message_actions\migration.sql") -Force
  $prismaClientStage = Join-Path $orchContext "prisma-client"
  if (Test-Path $prismaClientStage) { Remove-Item -LiteralPath $prismaClientStage -Recurse -Force }
  Copy-Item -LiteralPath (Join-Path $Root "orchestrator\node_modules\.prisma\client") -Destination $prismaClientStage -Recurse -Force
  foreach ($dashboardArtifact in @(".openai", "client", "server")) {
    $dashboardPath = Join-Path (Join-Path $Root "dist") $dashboardArtifact
    if (-not (Test-Path $dashboardPath)) { throw "Artefato do Dashboard ausente: $dashboardArtifact" }
    Copy-Item -LiteralPath $dashboardPath -Destination (Join-Path $dashContext "dist") -Recurse -Force
  }
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot "Dockerfile.orchestrator-emergencyfix3-overlay") -Destination (Join-Path $orchContext "Dockerfile") -Force
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot "Dockerfile.dashboard-emergencyfix3-overlay") -Destination (Join-Path $dashContext "Dockerfile") -Force
  [System.IO.Compression.ZipFile]::CreateFromDirectory($orchContext, (Join-Path $payload "orchestrator-context.zip"), [System.IO.Compression.CompressionLevel]::Optimal, $false)
  [System.IO.Compression.ZipFile]::CreateFromDirectory($dashContext, (Join-Path $payload "dashboard-context.zip"), [System.IO.Compression.CompressionLevel]::Optimal, $false)
  Remove-Item -LiteralPath $orchContext,$dashContext -Recurse -Force
  $files = [ordered]@{}
  foreach ($name in @("app.asar", "orchestrator-context.zip", "dashboard-context.zip")) {
    $file = Join-Path $payload $name
    $files[$name] = [ordered]@{ sha256 = Hash $file; sizeBytes = (Get-Item $file).Length }
  }
  $manifest = [ordered]@{
    product = "Nexo Ops Desktop EmergencyFix3"
    version = $Version
    baseVersion = "1.0.2-hotfix1-delta"
    source = "C:\Users\Pc\Downloads\projetos\whats"
    builtAt = [DateTime]::UtcNow.ToString("o")
    files = $files
    databaseSchemaChanged = $true
    includesPostgres = $false
    includesRedis = $false
    preservesVolumesAndSessions = $true
  }
  [IO.File]::WriteAllText((Join-Path $payload "emergencyfix3-manifest.json"), ($manifest | ConvertTo-Json -Depth 6), [Text.UTF8Encoding]::new($false))
  $payloadZip = Join-Path $stage "emergencyfix3-payload.zip"
  [System.IO.Compression.ZipFile]::CreateFromDirectory($payload, $payloadZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
  Step "Selftest do payload" { & $PowerShell -NoLogo -NoProfile -ExecutionPolicy Bypass -File $Apply -PayloadZip $payloadZip -SelfTest }
  Step "Compilação NSIS do EmergencyFix3" { & $Nsis "/V3" "/INPUTCHARSET" "UTF8" "/DOUTPUT_FILE=$Artifact" "/DAPPLY_SCRIPT=$Apply" "/DPAYLOAD_ZIP=$payloadZip" $NsisFile }
  if (-not (Test-Path $Artifact -PathType Leaf)) { throw "NSIS não gerou o executável." }
  $item = Get-Item $Artifact
  $result = [ordered]@{ file = $Artifact; sizeBytes = $item.Length; sha256 = Hash $Artifact; version = $Version; manifest = $manifest }
  $result | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $Out "NexoOps-1.0.2-EmergencyFix3.validation.json") -Encoding UTF8
  Write-Host "PATCH_EXE=$Artifact"
  Write-Host "PATCH_SIZE_BYTES=$($item.Length)"
  Write-Host "PATCH_SHA256=$($result.sha256)"
} finally {
  if (-not $KeepStage -and (Test-Path $stage)) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
}
