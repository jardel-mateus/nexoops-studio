param(
  [Parameter(Mandatory = $true)][string]$Payload,
  [switch]$Rollback,
  [switch]$ValidateOnly
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$version = '1.0.2-emergencyfix2'
$installRoot = 'C:\Program Files\NexoOps'
$dataRoot = Join-Path $env:ProgramData 'NexoOps'
$configRoot = Join-Path $dataRoot 'config'
$envFile = Join-Path $configRoot '.env'
$composeFile = Join-Path $installRoot 'resources\deploy\docker-compose.desktop.yml'
$project = 'nexo-desktop'
$logRoot = Join-Path $dataRoot 'logs'
$logFile = Join-Path $logRoot 'update-emergencyfix2.log'
$backupRoot = Join-Path $dataRoot ('backups\EmergencyFix2-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
$payload = [IO.Path]::GetFullPath($Payload)

New-Item -ItemType Directory -Force -Path $logRoot | Out-Null
function Log([string]$Message) { Add-Content -LiteralPath $logFile -Encoding UTF8 -Value ((Get-Date -Format o) + ' ' + $Message) }
function RunDocker([string[]]$Args) {
  $output = @(& $script:docker @Args 2>&1)
  $code = $LASTEXITCODE
  if ($code -ne 0) { throw ('Docker falhou (' + ($Args -join ' ') + '): ' + (($output | ForEach-Object { [string]$_ }) -join ' ')) }
  return (($output | ForEach-Object { [string]$_ }) -join [Environment]::NewLine).Trim()
}
function Compose([string[]]$Args) { RunDocker (@('compose','--project-name',$project,'--env-file',$envFile,'-f',$composeFile) + $Args) }
function Sha256([string]$Path) {
  $algorithm = [Security.Cryptography.SHA256]::Create()
  $stream = [IO.File]::OpenRead($Path)
  try { return ([BitConverter]::ToString($algorithm.ComputeHash($stream))).Replace('-', '').ToLowerInvariant() }
  finally { $stream.Dispose(); $algorithm.Dispose() }
}
function AssertPayload {
  $manifestFile = Join-Path $payload 'manifest.json'
  $bundle = Join-Path $payload 'nexoops-images.tar.gz'
  if (!(Test-Path -LiteralPath $manifestFile) -or !(Test-Path -LiteralPath $bundle)) { throw 'Payload EmergencyFix2 incompleto.' }
  $manifest = Get-Content -LiteralPath $manifestFile -Raw | ConvertFrom-Json
  if ($manifest.version -ne $version) { throw 'Versão do payload divergente.' }
  $tags = @($manifest.images | ForEach-Object { [string]$_.tag })
  if ($tags.Count -ne 2 -or $tags -notcontains ('nexoops/orchestrator:' + $version) -or $tags -notcontains ('nexoops/dashboard:' + $version)) { throw 'O payload precisa conter somente Orchestrator e Dashboard EmergencyFix2.' }
  if ((Get-Item -LiteralPath $bundle).Length -ne [long]$manifest.bundleSizeBytes -or (Sha256 $bundle) -ne [string]$manifest.bundleSha256) { throw 'Bundle de imagens corrompido.' }
  return $manifest
}
function BackupState {
  New-Item -ItemType Directory -Force -Path $backupRoot | Out-Null
  Copy-Item -LiteralPath $envFile -Destination (Join-Path $backupRoot '.env') -Force
  Copy-Item -LiteralPath $composeFile -Destination (Join-Path $backupRoot 'docker-compose.desktop.yml') -Force
  $snapshot = [ordered]@{ createdAt = (Get-Date).ToString('o'); version = $version; project = $project; oldImageIds = @{} }
  foreach ($service in @('orchestrator','dashboard','postgres','redis')) {
    try {
      $id = (Compose @('ps','-q',$service)).Trim()
      if ($id) { $snapshot.oldImageIds[$service] = (RunDocker @('inspect','--format','{{.Image}}',$id)).Trim() }
    } catch { Log ('snapshot ' + $service + ': ' + $_.Exception.Message) }
  }
  $snapshot | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $backupRoot 'snapshot.json') -Encoding UTF8
  $pg = (Compose @('ps','-q','postgres')).Trim()
  if ($pg) {
    try {
      $dump = Join-Path $backupRoot 'postgres.dump'
      RunDocker @('exec',$pg,'sh','-c','pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc -f /tmp/nexo-emergencyfix2.dump') | Out-Null
      RunDocker @('cp',($pg + ':/tmp/nexo-emergencyfix2.dump'),$dump) | Out-Null
      if ((Get-Item -LiteralPath $dump).Length -lt 100) { throw 'pg_dump vazio.' }
      RunDocker @('exec',$pg,'rm','-f','/tmp/nexo-emergencyfix2.dump') | Out-Null
    } catch { throw ('Backup PostgreSQL falhou; atualização cancelada: ' + $_.Exception.Message) }
  }
  return $snapshot
}
function WaitHealthy {
  $deadline = (Get-Date).AddMinutes(3)
  do {
    $ok = $true
    foreach ($service in @('postgres','redis','orchestrator','dashboard')) {
      $id = (Compose @('ps','-q',$service)).Trim()
      if (!$id) { $ok = $false; continue }
      $health = (RunDocker @('inspect','--format','{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}',$id)).Trim()
      if ($health -ne 'healthy') { $ok = $false }
    }
    if ($ok) { return }
    Start-Sleep -Seconds 5
  } while ((Get-Date) -lt $deadline)
  throw 'PostgreSQL, Redis, Orchestrator e Dashboard não ficaram healthy.'
}
function Restore([string]$Reason) {
  Log ('ROLLBACK: ' + $Reason)
  if (Test-Path -LiteralPath (Join-Path $backupRoot '.env')) { Copy-Item -LiteralPath (Join-Path $backupRoot '.env') -Destination $envFile -Force }
  if (Test-Path -LiteralPath (Join-Path $backupRoot 'docker-compose.desktop.yml')) { Copy-Item -LiteralPath (Join-Path $backupRoot 'docker-compose.desktop.yml') -Destination $composeFile -Force }
  try { Compose @('up','-d','--no-deps','orchestrator','dashboard') | Out-Null } catch { Log ('ROLLBACK_FAILED: ' + $_.Exception.Message) }
}

try {
  if ($ValidateOnly) { AssertPayload | Out-Null; exit 0 }
  $dockerCommand = Get-Command docker.exe -ErrorAction SilentlyContinue
  $script:docker = if ($dockerCommand) { $dockerCommand.Source } else { Join-Path ${env:ProgramW6432} 'Docker\Docker\resources\bin\docker.exe' }
  if (!(Test-Path -LiteralPath $script:docker)) { throw 'Docker não encontrado; nenhuma alteração realizada.' }
  RunDocker @('info','--format','{{.OSType}}') | Out-Null
  if (!(Test-Path -LiteralPath $installRoot) -or !(Test-Path -LiteralPath $composeFile) -or !(Test-Path -LiteralPath $envFile)) { throw 'Instalação Nexo Ops não encontrada no caminho padrão.' }
  $manifest = AssertPayload
  $driveName = ([IO.Path]::GetPathRoot($dataRoot)).Substring(0,1)
  $free = (Get-PSDrive -Name $driveName).Free
  $bundleBytes = (Get-Item -LiteralPath (Join-Path $payload 'nexoops-images.tar.gz')).Length
  if ($free -lt ($bundleBytes * 2 + 2GB)) { throw ('Espaço livre insuficiente no disco de dados: ' + [math]::Round($free / 1GB, 2) + ' GB.') }
  $snapshot = BackupState
  if ($Rollback) { Restore 'rollback solicitado'; exit 0 }
  $bundle = Join-Path $payload 'nexoops-images.tar.gz'
  RunDocker @('load','-i',$bundle) | Out-Null
  $config = [IO.File]::ReadAllText($envFile)
  if ($config -match '(?m)^NEXOOPS_IMAGE_VERSION=') { $config = [regex]::Replace($config,'(?m)^NEXOOPS_IMAGE_VERSION=.*$','NEXOOPS_IMAGE_VERSION=' + $version) } else { $config += "`r`nNEXOOPS_IMAGE_VERSION=$version`r`n" }
  [IO.File]::WriteAllText($envFile,$config,(New-Object Text.UTF8Encoding($false)))
  Compose @('up','-d','--no-deps','orchestrator','dashboard') | Out-Null
  WaitHealthy
  Log ('SUCCESS version=' + $version + ' backup=' + $backupRoot)
  exit 0
} catch {
  Log ('ERROR: ' + $_.Exception.Message)
  if ($backupRoot -and (Test-Path -LiteralPath (Join-Path $backupRoot 'snapshot.json'))) { Restore $_.Exception.Message }
  Write-Error $_.Exception.Message
  exit 1
}
