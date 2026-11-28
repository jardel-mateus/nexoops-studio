$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = (Get-Location).Path
$sourceInstall = 'C:\Program Files\NexoOps'
$buildRoot = if ($env:NEXO_HOTFIX_QA_ROOT) {
  [IO.Path]::GetFullPath($env:NEXO_HOTFIX_QA_ROOT)
} else {
  Join-Path $root '.runtime\hotfix-nomes-1.0.3.1-build6'
}
New-Item -ItemType Directory -Force -Path $buildRoot | Out-Null
$packageRoot = Join-Path $buildRoot 'extracted-package'
$zipPath = Join-Path (Join-Path $root 'dist-release') 'NexoOps-Hotfix-Nomes-1.0.3.1.zip'
$hotfixScript = Join-Path $packageRoot 'Hotfix.ps1'
$fixture = Join-Path $buildRoot ('qa-fixture-' + [guid]::NewGuid().ToString('N').Substring(0,8))
$project = 'nexo-hotfix-qa-' + ([guid]::NewGuid().ToString('N').Substring(0,10))
$docker = (Get-Command docker.exe -ErrorAction Stop).Source
$compose = Join-Path $fixture 'install\resources\deploy\docker-compose.desktop.yml'
$envFile = Join-Path $fixture 'state\config\.env'
$reportPath = Join-Path $buildRoot 'qa-report.json'
$envData = Join-Path $fixture 'state\data'
$upStarted = $false

function Invoke-Docker([string[]]$Arguments) {
  $previousPreference = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $output = @(& $docker @Arguments 2>&1)
    $code = $LASTEXITCODE
  } finally { $ErrorActionPreference = $previousPreference }
  if ($code -ne 0) {
    $operation = ($Arguments | Select-Object -First 3) -join ' '
    $diagnostic = (($output | ForEach-Object { [string]$_ }) -join ' ').Trim()
    $diagnostic = $diagnostic -replace '(?i)(password|token|secret|api[_-]?key|session[_-]?encryption[_-]?key)\s*[=:]\s*[^,\s;]+','$1=[REDACTED]'
    $diagnostic = $diagnostic -replace '(?i)(postgresql://)[^@\s]+@','$1[REDACTED]@'
    $diagnostic = $diagnostic -replace '(?i)\b[a-f0-9]{48,}\b','[REDACTED]'
    if ($diagnostic.Length -gt 400) { $diagnostic=$diagnostic.Substring(0,400) }
    throw ('Docker falhou em ' + $operation + ': ' + $diagnostic)
  }
  return (($output | ForEach-Object { [string]$_ }) -join [Environment]::NewLine).Trim()
}
function Compose([string[]]$Arguments) {
  return Invoke-Docker (@('compose','--project-name',$project,'--env-file',$envFile,'-f',$compose) + $Arguments)
}
function Service([string]$Name) {
  $id = (Compose @('ps','-a','-q',$Name)).Trim()
  if (!$id) { throw ('Serviço de QA ausente: ' + $Name) }
  $health = Invoke-Docker @('inspect','--format','{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}',$id)
  $image = Invoke-Docker @('inspect','--format','{{.Image}}',$id)
  $ref = Invoke-Docker @('inspect','--format','{{.Config.Image}}',$id)
  return [pscustomobject]@{id=$id;health=$health;imageId=$image;imageRef=$ref}
}
function Wait-Healthy {
  Wait-Services @('postgres','redis','orchestrator','dashboard')
}
function Wait-Services([string[]]$Names) {
  $end = (Get-Date).AddMinutes(3)
  do {
    $ok = $true
    foreach ($name in $Names) {
      try { if ((Service $name).health -ne 'healthy') { $ok = $false } }
      catch { $ok = $false }
    }
    if ($ok) { return }
    Start-Sleep -Seconds 4
  } while ((Get-Date) -lt $end)
  throw 'A cópia isolada RC1 não ficou healthy.'
}
function Get-Hex([int]$ByteCount) {
  $bytes = New-Object byte[] $ByteCount
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  return [BitConverter]::ToString($bytes).Replace('-','')
}
function Get-Base64Key([int]$ByteCount) {
  $bytes = New-Object byte[] $ByteCount
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  return [Convert]::ToBase64String($bytes)
}
function Run-Hotfix([string[]]$Arguments) {
  $output = @(& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $hotfixScript @Arguments 2>&1)
  $exitCode = [int]$LASTEXITCODE
  foreach ($line in $output) { Write-Host ([string]$line) }
  return $exitCode
}

if (!(Test-Path -LiteralPath $zipPath) -or !(Test-Path -LiteralPath (Join-Path $sourceInstall 'NexoOps.exe'))) {
  throw 'Pacote ou instalação RC1 de referência ausente.'
}
if (!(Test-Path -LiteralPath $packageRoot)) {
  Expand-Archive -LiteralPath $zipPath -DestinationPath $packageRoot
}
if (Test-Path -LiteralPath (Join-Path $packageRoot 'NexoOps-Hotfix-Nomes-1.0.3.1\Hotfix.ps1')) {
  $packageRoot = Join-Path $packageRoot 'NexoOps-Hotfix-Nomes-1.0.3.1'
  $hotfixScript = Join-Path $packageRoot 'Hotfix.ps1'
}
if (!(Test-Path -LiteralPath $hotfixScript)) { throw 'Hotfix.ps1 não foi localizado na raiz do ZIP extraído.' }
if (Test-Path -LiteralPath $fixture) { throw 'Fixture QA já existe; não vou sobrescrever.' }
if ((Invoke-Docker @('info','--format','{{.OSType}}')) -ne 'linux') { throw 'Docker Engine não está pronto para QA.' }

$runtimeFiles = @(
  'NexoOps.exe',
  'resources\app.asar',
  'resources\deploy\docker-compose.desktop.yml',
  'resources\deploy\build-info.json',
  'resources\deploy\images\manifest.json',
  'resources\deploy\images\nexoops-images.tar.gz'
)
foreach ($relative in $runtimeFiles) {
  $source = Join-Path $sourceInstall $relative
  $target = Join-Path (Join-Path $fixture 'install') $relative
  if (!(Test-Path -LiteralPath $source -PathType Leaf)) { throw ('Base RC1 não contém ' + $relative) }
  New-Item -ItemType Directory -Force -Path (Split-Path $target -Parent) | Out-Null
  Copy-Item -LiteralPath $source -Destination $target
}
foreach ($directory in @('postgres','redis','whatsapp','logs','ai-models','media')) {
  New-Item -ItemType Directory -Force -Path (Join-Path $envData $directory) | Out-Null
}
New-Item -ItemType Directory -Force -Path (Split-Path $envFile -Parent) | Out-Null
Set-Content -LiteralPath (Join-Path $envData 'whatsapp\QA-ONLY-NO-REAL-SESSIONS.txt') -Value 'Fixture isolada. Nenhum auth state real foi copiado.' -Encoding UTF8
[IO.File]::WriteAllText((Join-Path $fixture 'hotfix-qa.marker'),(@{project=$project} | ConvertTo-Json -Compress),(New-Object Text.UTF8Encoding($false)))
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
$listener.Start()
$port = ([Net.IPEndPoint]$listener.LocalEndpoint).Port
$listener.Stop()
$dataPath = [IO.Path]::GetFullPath($envData).Replace('\','/')
$fake = [ordered]@{
  POSTGRES_DB='orchestrator'
  POSTGRES_USER='orchestrator'
  POSTGRES_PASSWORD=(Get-Hex 24)
  NEXO_DESKTOP_DATA_DIR=$dataPath
  NEXOOPS_IMAGE_VERSION='1.0.2'
  SESSION_ENCRYPTION_KEY=(Get-Base64Key 32)
  API_TOKEN=(Get-Hex 32)
  NEXO_DESKTOP_DASHBOARD_PORT=[string]$port
  LOG_LEVEL='warn'
  LOCAL_AI_MODEL_ID='fixture/offline'
  LOCAL_AI_MODEL_DIR=''
  LOCAL_AI_DTYPE='q4f16'
  LOCAL_AI_MODEL_SHA256='b11c1dd99efd57e6c6e5bc4443a019931a5fbd5dd500d48644d8225f5ce0b2cb'
  NEXOOPS_BUILD_COMMIT='qa-rc1-copy'
  NEXOOPS_BUILD_TIMESTAMP='2026-10-07T00:00:00Z'
  GLOBAL_CONCURRENCY='1'
  GROUP_SEND_INTERVAL_MS='30000'
  PRIVATE_SEND_INTERVAL_MS='5000'
  DASHBOARD_ADMIN_PASSWORD_HASH='fixture-only-not-a-real-credential'
  DASHBOARD_SESSION_SECRET=(Get-Hex 32)
  NEXO_DESKTOP_MODE='true'
  DESKTOP_BOOTSTRAP_SECRET=(Get-Hex 32)
  NEXT_PUBLIC_AI_FEATURE_ENABLED='false'
  NEXO_DESKTOP_NETWORK_NAME=($project + '-network')
}
$envLines = foreach ($entry in $fake.GetEnumerator()) { $entry.Key + '=' + $entry.Value }
[IO.File]::WriteAllLines($envFile,$envLines,(New-Object Text.UTF8Encoding($false)))

$result = [ordered]@{
  isolatedRc1Copy=$true
  realInstallModified=$false
  realWhatsappAuthCopied=$false
  apply='PENDING'
  manualRevert='PENDING'
  automaticRollback='PENDING'
  postgresContainerIdUnchanged=$false
  redisContainerIdUnchanged=$false
  sentinelPreserved=$false
}
try {
  Write-Host 'Iniciando serviços RC1 em cópia QA isolada...'
  $upStarted = $true
  $null = Compose @('up','-d','postgres','redis')
  Wait-Services @('postgres','redis')
  $null = Compose @('up','-d','--no-deps','orchestrator')
  Wait-Services @('orchestrator')
  $null = Compose @('up','-d','--no-deps','dashboard')
  Wait-Healthy
  $pgBefore = Service 'postgres'
  $redisBefore = Service 'redis'
  $sentinel = Join-Path $envData 'whatsapp\QA-ONLY-NO-REAL-SESSIONS.txt'
  $sentinelHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $sentinel).Hash

  Write-Host 'Testando aplicação do pacote...'
  if ((Run-Hotfix @('-Mode','Apply','-FixtureRoot',$fixture)) -ne 0) { throw 'Apply falhou na cópia isolada.' }
  Wait-Healthy
  $result.apply = 'PASS'
  if ((Get-Content -LiteralPath $envFile | Where-Object { $_ -like 'NEXOOPS_IMAGE_VERSION=*' }) -ne 'NEXOOPS_IMAGE_VERSION=1.0.3.1') {
    throw 'A cópia QA não avançou para 1.0.3.1.'
  }
  if ((Service 'postgres').id -ne $pgBefore.id -or (Service 'redis').id -ne $redisBefore.id) {
    throw 'O apply recriou PostgreSQL ou Redis na cópia QA.'
  }
  if ((Get-FileHash -Algorithm SHA256 -LiteralPath $sentinel).Hash -ne $sentinelHash) { throw 'Sentinel de sessão QA mudou.' }

  Write-Host 'Testando reversão manual...'
  if ((Run-Hotfix @('-Mode','Revert','-FixtureRoot',$fixture)) -ne 0) { throw 'Revert manual falhou na cópia isolada.' }
  Wait-Healthy
  $result.manualRevert = 'PASS'
  if ((Get-Content -LiteralPath $envFile | Where-Object { $_ -like 'NEXOOPS_IMAGE_VERSION=*' }) -ne 'NEXOOPS_IMAGE_VERSION=1.0.2') {
    throw 'O revert manual não restaurou a versão RC1.'
  }
  if ((Service 'postgres').id -ne $pgBefore.id -or (Service 'redis').id -ne $redisBefore.id) {
    throw 'O revert manual recriou PostgreSQL ou Redis na cópia QA.'
  }

  Write-Host 'Injetando falha de health para testar rollback automático...'
  $failedApplyCode = Run-Hotfix @('-Mode','Apply','-FixtureRoot',$fixture,'-InjectHealthFailure')
  if ($failedApplyCode -eq 0) { throw 'O teste injetado deveria falhar antes do commit.' }
  Wait-Healthy
  $result.automaticRollback = 'PASS'
  if ((Get-Content -LiteralPath $envFile | Where-Object { $_ -like 'NEXOOPS_IMAGE_VERSION=*' }) -ne 'NEXOOPS_IMAGE_VERSION=1.0.2') {
    throw 'O rollback automático não restaurou a versão RC1.'
  }
  if ((Service 'postgres').id -ne $pgBefore.id -or (Service 'redis').id -ne $redisBefore.id) {
    throw 'O rollback automático recriou PostgreSQL ou Redis na cópia QA.'
  }
  $result.postgresContainerIdUnchanged = $true
  $result.redisContainerIdUnchanged = $true
  $result.sentinelPreserved = ((Get-FileHash -Algorithm SHA256 -LiteralPath $sentinel).Hash -eq $sentinelHash)
  if (!$result.sentinelPreserved) { throw 'O sentinel de sessão QA foi alterado.' }
} finally {
  if ($upStarted) {
    try { $null = Compose @('down') } catch { Write-Warning 'Não foi possível encerrar apenas a composição QA isolada.' }
  }
  $result.project = $project
  $result.fixture = $fixture
  $result.completedAt = (Get-Date).ToString('o')
  Set-Content -LiteralPath $reportPath -Value ($result | ConvertTo-Json -Depth 8) -Encoding UTF8
}
Get-Content -LiteralPath $reportPath
