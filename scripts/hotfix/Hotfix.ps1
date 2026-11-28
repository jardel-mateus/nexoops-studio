param(
  [ValidateSet('Apply','Revert')][string]$Mode = 'Apply',
  [string]$FixtureRoot,
  [switch]$InjectHealthFailure
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$targetVersion = '1.0.3.1'
$baseVersion = '1.0.2'
$script:mutated = $false
$script:servicesStopped = $false
$script:backupReady = $false
$script:activeBackup = $null
$script:project = 'nexo-desktop'
$script:docker = $null
$script:mutexHeld = $false

$packageRoot = [IO.Path]::GetFullPath($PSScriptRoot)
$payloadRoot = Join-Path $packageRoot 'payload'
$nativeProgramFiles = if ($env:ProgramW6432) { $env:ProgramW6432 } else { $env:ProgramFiles }
$installRoot = Join-Path $nativeProgramFiles 'NexoOps'
$programDataRoot = Join-Path $env:ProgramData 'NexoOps'
$stateRoot = $programDataRoot
$isFixture = ![string]::IsNullOrWhiteSpace($FixtureRoot)

if ($isFixture) {
  $fixture = [IO.Path]::GetFullPath($FixtureRoot).TrimEnd('\')
  $markerPath = Join-Path $fixture 'hotfix-qa.marker'
  if (!(Test-Path -LiteralPath $markerPath)) { throw 'A validação isolada exige hotfix-qa.marker.' }
  $marker = Get-Content -LiteralPath $markerPath -Raw | ConvertFrom-Json
  if (!$marker.project -or $marker.project -notmatch '^nexo-hotfix-qa-[a-z0-9-]+$') { throw 'Identificador da fixture inválido.' }
  $script:project = [string]$marker.project
  $installRoot = Join-Path $fixture 'install'
  $stateRoot = Join-Path $fixture 'state'
  $dataRoot = Join-Path $stateRoot 'data'
  foreach ($path in @($installRoot,$stateRoot,$dataRoot)) {
    if (![IO.Path]::GetFullPath($path).StartsWith(($fixture + '\'),[StringComparison]::OrdinalIgnoreCase)) {
      throw 'Caminho de fixture fora da raiz isolada.'
    }
  }
} else {
  $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  if (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    $quotedScript = '"' + $PSCommandPath + '"'
    $elevatedArgs = @('-NoProfile','-ExecutionPolicy','Bypass','-File',$quotedScript,'-Mode',$Mode)
    $child = Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $elevatedArgs -Wait -PassThru
    exit $child.ExitCode
  }
}

$envFile = Join-Path (Join-Path $stateRoot 'config') '.env'
$composeFile = Join-Path $installRoot 'resources\deploy\docker-compose.desktop.yml'
$exeFile = Join-Path $installRoot 'NexoOps.exe'
$logDir = Join-Path $stateRoot 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$logFile = Join-Path $logDir 'hotfix-nomes-1.0.3.1.log'
$mutexName = 'Global\NexoOpsNamesHotfix-' + $script:project
$mutex = New-Object Threading.Mutex($false,$mutexName)

function Log([string]$Message) {
  Add-Content -LiteralPath $logFile -Encoding UTF8 -Value ((Get-Date -Format o) + ' ' + $Message)
}
function FileHash([string]$Path) {
  $stream = [IO.File]::OpenRead($Path)
  $algorithm = [Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-','') }
  finally { $stream.Dispose(); $algorithm.Dispose() }
}
function Write-Status([string]$Message) {
  Log $Message
  Write-Host $Message
}
function Read-EnvMap([string]$Path) {
  $values = @{}
  foreach ($line in [IO.File]::ReadAllLines($Path)) {
    if ($line -match '^\s*([A-Z0-9_]+)=(.*)$') {
      $value = $matches[2].Trim()
      if ($value.Length -ge 2 -and $value.StartsWith('"') -and $value.EndsWith('"')) {
        $value = $value.Substring(1,$value.Length - 2)
      }
      $values[$matches[1]] = $value
    }
  }
  return $values
}
function Invoke-Docker([string[]]$Arguments) {
  $previousPreference = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $output = @(& $script:docker @Arguments 2>&1)
    $code = $LASTEXITCODE
  } finally { $ErrorActionPreference = $previousPreference }
  if ($code -ne 0) {
    $operation = ($Arguments | Select-Object -First 3) -join ' '
    $diagnostic = (($output | ForEach-Object { [string]$_ }) -join ' ').Trim()
    foreach ($key in @($script:envValues.Keys | Where-Object { $_ -match '(?i)password|token|secret|key' })) {
      $value = [string]$script:envValues[$key]
      if ($value.Length -ge 6) { $diagnostic = $diagnostic.Replace($value,'[REDACTED]') }
    }
    $diagnostic = $diagnostic -replace '(?i)(password|token|secret|api[_-]?key|session[_-]?encryption[_-]?key)\s*[=:]\s*[^,\s;]+','$1=[REDACTED]'
    $diagnostic = $diagnostic -replace '(?i)(postgresql://)[^@\s]+@','$1[REDACTED]@'
    $diagnostic = $diagnostic -replace '(?i)\b[a-f0-9]{48,}\b','[REDACTED]'
    if ($diagnostic.Length -gt 400) { $diagnostic = $diagnostic.Substring(0,400) }
    Log ('Docker error operation=' + $operation + ' code=' + $code + ' details=' + $diagnostic)
    throw ('Falha no Docker durante ' + $operation + ' (código ' + $code + '): ' + $diagnostic)
  }
  return (($output | ForEach-Object { [string]$_ }) -join [Environment]::NewLine).Trim()
}
function Compose([string[]]$Arguments) {
  return Invoke-Docker (@('compose','--project-name',$script:project,'--env-file',$envFile,'-f',$composeFile) + $Arguments)
}
function Get-ComposeId([string]$Service) {
  return (Compose @('ps','-a','-q',$Service)).Trim()
}
function Get-ContainerValue([string]$Id,[string]$Format) {
  return (Invoke-Docker @('inspect','--format',$Format,$Id)).Trim()
}
function Get-ServiceSnapshot([string]$Service) {
  $id = Get-ComposeId $Service
  if (!$id) { throw ('Serviço ausente: ' + $Service) }
  $health = Get-ContainerValue $id '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}'
  $imageId = Get-ContainerValue $id '{{.Image}}'
  $imageRef = Get-ContainerValue $id '{{.Config.Image}}'
  $labels = Get-ContainerValue $id '{{json .Config.Labels}}' | ConvertFrom-Json
  $labelProject = [string]$labels.'com.docker.compose.project'
  $labelService = [string]$labels.'com.docker.compose.service'
  $labelCompose = [string]$labels.'com.docker.compose.project.config_files'
  if ($labelProject -ne $script:project -or $labelService -ne $Service) {
    throw ('O contêiner não pertence ao projeto/serviço esperado: ' + $Service)
  }
  if (!$labelCompose.ToLowerInvariant().Contains($composeFile.ToLowerInvariant())) {
    throw ('O contêiner aponta para outro compose: ' + $Service)
  }
  return [pscustomobject]@{ service=$Service; containerId=$id; health=$health; imageId=$imageId; imageRef=$imageRef }
}
function Wait-AppHealth {
  $deadline = (Get-Date).AddMinutes(3)
  do {
    $allHealthy = $true
    foreach ($service in @('postgres','redis','orchestrator','dashboard')) {
      try {
        $snapshot = Get-ServiceSnapshot $service
        if ($snapshot.health -ne 'healthy') { $allHealthy = $false }
      } catch { $allHealthy = $false }
    }
    if ($allHealthy) { return }
    Start-Sleep -Seconds 4
  } while ((Get-Date) -lt $deadline)
  throw 'O health check não estabilizou em até 3 minutos.'
}
function Wait-ServiceHealthy([string]$Service) {
  $deadline = (Get-Date).AddMinutes(3)
  do {
    try {
      $snapshot = Get-ServiceSnapshot $Service
      if ($snapshot.health -eq 'healthy') { return }
    } catch {}
    Start-Sleep -Seconds 4
  } while ((Get-Date) -lt $deadline)
  throw ('O serviço não ficou healthy: ' + $Service)
}
function Ensure-DockerEngine {
  $command = Get-Command docker.exe -ErrorAction SilentlyContinue
  $script:docker = if ($command) { $command.Source } else { Join-Path $nativeProgramFiles 'Docker\Docker\resources\bin\docker.exe' }
  if (!(Test-Path -LiteralPath $script:docker)) { throw 'Docker Desktop não está instalado. Hotfix cancelado sem alteração.' }
  try {
    $osType = Invoke-Docker @('info','--format','{{.OSType}}')
    if ($osType -ne 'linux') { throw 'O engine Docker não é Linux.' }
    return
  } catch {
    $desktop = Join-Path $nativeProgramFiles 'Docker\Docker\Docker Desktop.exe'
    if (!(Test-Path -LiteralPath $desktop)) { throw 'O Docker Engine não está disponível. Hotfix cancelado sem alteração.' }
    Write-Status 'Aguardando o Docker Desktop iniciar...'
    Start-Process -FilePath $desktop -WindowStyle Hidden
    $deadline = (Get-Date).AddMinutes(5)
    do {
      Start-Sleep -Seconds 4
      try {
        if ((Invoke-Docker @('info','--format','{{.OSType}}')) -eq 'linux') { return }
      } catch {}
    } while ((Get-Date) -lt $deadline)
    throw 'O Docker Engine não iniciou. Hotfix cancelado sem alterar os serviços.'
  }
}
function Copy-VerifiedTree([string]$Source,[string]$Destination) {
  if (!(Test-Path -LiteralPath $Source)) { throw ('Pasta obrigatória ausente: ' + (Split-Path $Source -Leaf)) }
  New-Item -ItemType Directory -Force -Path $Destination | Out-Null
  $root = [IO.Path]::GetFullPath($Source).TrimEnd('\') + '\'
  $records = @()
  foreach ($entry in Get-ChildItem -LiteralPath $Source -File -Recurse) {
    $relative = $entry.FullName.Substring($root.Length)
    $target = Join-Path $Destination $relative
    New-Item -ItemType Directory -Force -Path (Split-Path $target -Parent) | Out-Null
    Copy-Item -LiteralPath $entry.FullName -Destination $target -Force
    $sourceHash = FileHash $entry.FullName
    if ((FileHash $target) -ne $sourceHash) { throw 'A cópia de segurança das sessões não passou na verificação.' }
    $records += [pscustomobject]@{ path=$relative; length=(Get-Item -LiteralPath $target).Length; sha256=$sourceHash }
  }
  return ,$records
}
function Save-PostgresDump([string]$Destination) {
  $postgres = Get-ServiceSnapshot 'postgres'
  if ($postgres.health -ne 'healthy' -or $postgres.imageRef -ne 'postgres:16-alpine') { throw 'PostgreSQL não corresponde ao RC1 saudável.' }
  $temporary = '/tmp/nexo-hotfix-' + ([guid]::NewGuid().ToString('N')) + '.dump'
  $dumpCommand = 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc -f ' + $temporary
  $null = Invoke-Docker @('exec',$postgres.containerId,'sh','-c',$dumpCommand)
  $listing = Invoke-Docker @('exec',$postgres.containerId,'pg_restore','--list',$temporary)
  if ($listing.Length -lt 100) { throw 'pg_dump não produziu uma cópia verificável.' }
  $null = Invoke-Docker @('cp',($postgres.containerId + ':' + $temporary),$Destination)
  if (!(Test-Path -LiteralPath $Destination) -or (Get-Item -LiteralPath $Destination).Length -lt 100) {
    throw 'A cópia PostgreSQL não foi gravada corretamente.'
  }
  $null = Invoke-Docker @('exec',$postgres.containerId,'rm','-f',$temporary)
}
function Save-ApplicationFiles([string]$Destination) {
  $paths = @(
    'NexoOps.exe',
    'resources\app.asar',
    'resources\deploy\docker-compose.desktop.yml',
    'resources\deploy\build-info.json',
    'resources\deploy\images\manifest.json',
    'resources\deploy\images\nexoops-images.tar.gz'
  )
  foreach ($relative in $paths) {
    $source = Join-Path $installRoot $relative
    if (!(Test-Path -LiteralPath $source -PathType Leaf)) { throw ('Arquivo da instalação ausente: ' + $relative) }
    $target = Join-Path $Destination $relative
    New-Item -ItemType Directory -Force -Path (Split-Path $target -Parent) | Out-Null
    Copy-Item -LiteralPath $source -Destination $target -Force
    if ((FileHash $source) -ne (FileHash $target)) { throw ('Backup divergente: ' + $relative) }
  }
}
function Read-HotfixManifest {
  $manifestFile = Join-Path $payloadRoot 'manifest.json'
  if (!(Test-Path -LiteralPath $manifestFile)) { throw 'Manifesto do hotfix ausente.' }
  $manifest = Get-Content -LiteralPath $manifestFile -Raw | ConvertFrom-Json
  if ($manifest.version -ne $targetVersion -or $manifest.baseVersion -ne $baseVersion) { throw 'Manifesto não corresponde ao hotfix RC1.' }
  $filesRoot = Join-Path $payloadRoot 'files'
  $prefix = [IO.Path]::GetFullPath($filesRoot).TrimEnd('\') + '\'
  foreach ($file in $manifest.files) {
    $full = [IO.Path]::GetFullPath((Join-Path $filesRoot ([string]$file.path)))
    if (!$full.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)) { throw 'Caminho de arquivo inválido no manifesto.' }
    if (!(Test-Path -LiteralPath $full -PathType Leaf)) { throw ('Arquivo do pacote ausente: ' + $file.path) }
    if ((Get-Item -LiteralPath $full).Length -ne [long]$file.sizeBytes -or (FileHash $full) -ne [string]$file.sha256) {
      throw ('Arquivo do pacote corrompido: ' + $file.path)
    }
  }
  foreach ($image in $manifest.images) {
    if ($image.tag -notin @('nexoops/orchestrator:1.0.3.1','nexoops/dashboard:1.0.3.1')) {
      throw 'O manifesto contém uma imagem fora do escopo.'
    }
  }
  return $manifest
}
function Assert-RC1 {
  if (!(Test-Path -LiteralPath $exeFile) -or !(Test-Path -LiteralPath $composeFile) -or !(Test-Path -LiteralPath $envFile)) {
    throw 'Instalação Nexo Ops não encontrada no caminho padrão; nenhuma alteração realizada.'
  }
  $product = (Get-Item -LiteralPath $exeFile).VersionInfo.ProductVersion
  if ($product -ne '1.0.2.0') { throw ('Esta atualização exige exatamente o Nexo Ops 1.0.2 RC1. Detectado: ' + $product) }
  $script:envValues = Read-EnvMap $envFile
  if ($script:envValues['NEXOOPS_IMAGE_VERSION'] -ne $baseVersion) { throw 'A versão ativa não é 1.0.2; nada foi modificado.' }
  if (!$script:envValues['NEXO_DESKTOP_DATA_DIR']) { throw 'Diretório de dados ausente no .env.' }
  $script:dataRoot = [IO.Path]::GetFullPath($script:envValues['NEXO_DESKTOP_DATA_DIR'].Replace('/','\'))
  if ($isFixture -and !$script:dataRoot.StartsWith(([IO.Path]::GetFullPath($FixtureRoot).TrimEnd('\') + '\'),[StringComparison]::OrdinalIgnoreCase)) {
    throw 'A fixture não pode apontar para dados fora da sua própria raiz.'
  }
  $composeText = [IO.File]::ReadAllText($composeFile)
  if (!$composeText.Contains('postgres:16-alpine') -or !$composeText.Contains('redis:7.4-alpine')) { throw 'O compose não corresponde ao runtime RC1 esperado.' }
  if ($composeText.Contains('NEXO_SKIP_BOOTSTRAP')) { throw 'Compose inesperado; atualização cancelada por segurança.' }
  $baseMarker = 'NEXO_BOOTSTRAP_VERSION: ' + '$' + '{NEXOOPS_IMAGE_VERSION:-1.0.2}'
  if (!$composeText.Contains($baseMarker)) { throw 'A versão do bootstrap mudou; atualização cancelada sem alterar o banco.' }
  $expectedCount = ([regex]::Matches($composeText,[regex]::Escape(':-1.0.2'))).Count
  if ($expectedCount -ne 5) { throw 'O compose foi personalizado ou mudou; não foi possível validar a alteração mínima.' }
  foreach ($service in @('orchestrator','dashboard','postgres','redis')) {
    $snapshot = Get-ServiceSnapshot $service
    if ($snapshot.health -ne 'healthy') { throw ('Serviço não está healthy antes do hotfix: ' + $service) }
    if ($service -in @('orchestrator','dashboard') -and $snapshot.imageRef -ne ('nexoops/' + $service + ':1.0.2')) {
      throw ('Imagem inesperada no serviço ' + $service)
    }
    if ($service -eq 'redis' -and $snapshot.imageRef -ne 'redis:7.4-alpine') { throw 'Imagem Redis inesperada.' }
    $script:baseline[$service] = $snapshot
  }
}
function Assert-TargetVersion {
  $product = (Get-Item -LiteralPath $exeFile).VersionInfo.ProductVersion
  $script:envValues = Read-EnvMap $envFile
  if ($product -ne $targetVersion -or $script:envValues['NEXOOPS_IMAGE_VERSION'] -ne $targetVersion) {
    throw 'A instalação não está no hotfix 1.0.3.1; o rollback manual não foi executado.'
  }
  foreach ($service in @('orchestrator','dashboard','postgres','redis')) {
    $snapshot = Get-ServiceSnapshot $service
    if ($snapshot.health -ne 'healthy') { throw ('Serviço não está healthy antes do rollback: ' + $service) }
    if ($service -in @('orchestrator','dashboard') -and $snapshot.imageRef -ne ('nexoops/' + $service + ':1.0.3.1')) {
      throw ('Imagem de aplicação inesperada antes do rollback: ' + $service)
    }
    $script:baseline[$service] = $snapshot
  }
}
function Secure-Backup([string]$Path) {
  New-Item -ItemType Directory -Path $Path -Force | Out-Null
  if (!$isFixture) {
    $null = & icacls.exe $Path /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' 2>$null
    if ($LASTEXITCODE -ne 0) { throw 'Não foi possível restringir as permissões do backup.' }
  }
}
function Backup-CurrentState([string]$Path,[string]$Status) {
  Secure-Backup $Path
  $applicationBackup = Join-Path $Path 'application'
  Save-ApplicationFiles $applicationBackup
  New-Item -ItemType Directory -Force -Path (Join-Path $Path 'config') | Out-Null
  Copy-Item -LiteralPath $envFile -Destination (Join-Path $Path 'config\.env') -Force
  if ((FileHash $envFile) -ne (FileHash (Join-Path $Path 'config\.env'))) { throw 'Backup do .env divergente.' }
  $sessionBackup = Join-Path $Path 'whatsapp'
  $sessionRecords = Copy-VerifiedTree (Join-Path $script:dataRoot 'whatsapp') $sessionBackup
  Save-PostgresDump (Join-Path $Path 'postgres.dump')
  $images = @{}
  foreach ($service in @('orchestrator','dashboard')) {
    $images[$service] = @{ reference=$script:baseline[$service].imageRef; id=$script:baseline[$service].imageId; containerId=$script:baseline[$service].containerId }
    $resolvedId = Invoke-Docker @('image','inspect','--format','{{.Id}}',$script:baseline[$service].imageId)
    if ($resolvedId -ne $script:baseline[$service].imageId) { throw ('Imagem para rollback não está disponível: ' + $service) }
  }
  $manifest = [ordered]@{
    packageVersion=$targetVersion
    originalVersion=$baseVersion
    status=$Status
    project=$script:project
    createdAt=(Get-Date).ToString('o')
    imageIds=$images
    databaseDump=@{ file='postgres.dump'; sha256=(FileHash (Join-Path $Path 'postgres.dump')); verified=$true }
    sessionFiles=$sessionRecords
    note='O backup contém os estados pré-hotfix. O banco e as sessões não são restaurados automaticamente durante rollback.'
  }
  $script:activeBackup = $Path
  $script:backupManifest = $manifest
  Save-BackupManifest $Path $manifest
}
function Save-BackupManifest([string]$Path,$Manifest) {
  $temp = Join-Path $Path 'backup-manifest.json.tmp'
  $final = Join-Path $Path 'backup-manifest.json'
  $json = $Manifest | ConvertTo-Json -Depth 12
  [IO.File]::WriteAllText($temp,$json,(New-Object Text.UTF8Encoding($false)))
  Move-Item -LiteralPath $temp -Destination $final -Force
}
function Stop-OnlyNexoApp {
  foreach ($process in Get-Process -Name 'NexoOps' -ErrorAction SilentlyContinue) {
    try {
      if ($process.Path -and $process.Path.Equals($exeFile,[StringComparison]::OrdinalIgnoreCase)) {
        $null = $process.CloseMainWindow()
        if (!$process.WaitForExit(15000)) { $process.Kill(); $process.WaitForExit() }
      }
    } catch {}
  }
}
function Patch-Compose([string]$Text) {
  if ($Text.Contains('NEXO_SKIP_BOOTSTRAP')) { throw 'Compose contém uma diretiva de bootstrap não suportada.' }
  $old = ':-1.0.2'
  $count = ([regex]::Matches($Text,[regex]::Escape($old))).Count
  if ($count -ne 5) { throw 'O compose não passou na validação de alteração mínima.' }
  $newText = $Text.Replace($old,':-1.0.3.1')
  $oldMarker = 'NEXO_BOOTSTRAP_VERSION: ' + '$' + '{NEXOOPS_IMAGE_VERSION:-1.0.3.1}'
  if (!$newText.Contains($oldMarker)) { throw 'Não foi possível preservar o marcador de bootstrap RC1.' }
  $newText = $newText.Replace($oldMarker,'NEXO_BOOTSTRAP_VERSION: 1.0.2')
  if ($newText.Contains('NEXO_SKIP_BOOTSTRAP') -or !$newText.Contains('NEXO_BOOTSTRAP_VERSION: 1.0.2')) {
    throw 'Compose de hotfix inválido.'
  }
  return $newText
}
function Set-ImageVersion([string]$Version) {
  $text = [IO.File]::ReadAllText($envFile)
  $pattern = '(?m)^NEXOOPS_IMAGE_VERSION=.*$'
  if ([regex]::IsMatch($text,$pattern)) {
    $text = [regex]::Replace($text,$pattern,('NEXOOPS_IMAGE_VERSION=' + $Version),1)
  } else {
    $text = $text.TrimEnd() + [Environment]::NewLine + 'NEXOOPS_IMAGE_VERSION=' + $Version + [Environment]::NewLine
  }
  [IO.File]::WriteAllText($envFile,$text,(New-Object Text.UTF8Encoding($false)))
}
function Verify-LoadedImages($Manifest) {
  foreach ($image in $Manifest.images) {
    $actualId = Invoke-Docker @('image','inspect','--format','{{.Id}}',[string]$image.tag)
    $actualDiffIds = (Invoke-Docker @('image','inspect','--format','{{json .RootFS.Layers}}',[string]$image.tag) | ConvertFrom-Json)
    if (@($actualDiffIds).Count -ne @($image.rootfsDiffIds).Count) { throw ('Imagem não corresponde ao pacote: ' + $image.tag) }
    for ($i=0; $i -lt @($image.rootfsDiffIds).Count; $i++) {
      if ($actualDiffIds[$i] -ne $image.rootfsDiffIds[$i]) { throw ('Camada da imagem divergente: ' + $image.tag) }
    }
    $actualEnv = Invoke-Docker @('image','inspect','--format','{{json .Config.Env}}',[string]$image.tag) | ConvertFrom-Json
    foreach ($expected in $image.buildIdentityEnv) {
      if ($expected -and $actualEnv -notcontains [string]$expected) { throw ('Identidade da imagem divergente: ' + $image.tag) }
    }
    if ($actualId -ne [string]$image.id) { throw ('ID da imagem diverge do manifesto: ' + $image.tag) }
  }
}
function Install-Payload($Manifest) {
  $filesRoot = Join-Path $payloadRoot 'files'
  $imageBundle = Join-Path $filesRoot ([string]$Manifest.bundle)
  Write-Status 'Carregando somente as imagens de aplicação empacotadas...'
  $null = Invoke-Docker @('load','-i',$imageBundle)
  Verify-LoadedImages $Manifest
  $copyPaths = @(
    'NexoOps.exe',
    'resources\app.asar',
    'resources\deploy\build-info.json',
    'resources\deploy\images\manifest.json',
    'resources\deploy\images\nexoops-images.tar.gz'
  )
  foreach ($relative in $copyPaths) {
    $source = Join-Path $filesRoot $relative
    $target = Join-Path $installRoot $relative
    New-Item -ItemType Directory -Force -Path (Split-Path $target -Parent) | Out-Null
    Copy-Item -LiteralPath $source -Destination $target -Force
    if ((FileHash $source) -ne (FileHash $target)) { throw ('Falha ao instalar arquivo: ' + $relative) }
  }
  $composeText = [IO.File]::ReadAllText($composeFile)
  $patchedCompose = Patch-Compose $composeText
  [IO.File]::WriteAllText($composeFile,$patchedCompose,(New-Object Text.UTF8Encoding($false)))
  Set-ImageVersion $targetVersion
}
function Restore-ApplicationFiles([string]$BackupRoot) {
  $paths = @(
    'NexoOps.exe',
    'resources\app.asar',
    'resources\deploy\docker-compose.desktop.yml',
    'resources\deploy\build-info.json',
    'resources\deploy\images\manifest.json',
    'resources\deploy\images\nexoops-images.tar.gz'
  )
  foreach ($relative in $paths) {
    $saved = Join-Path (Join-Path $BackupRoot 'application') $relative
    $destination = Join-Path $installRoot $relative
    if (!(Test-Path -LiteralPath $saved)) { throw ('Arquivo ausente no backup: ' + $relative) }
    Copy-Item -LiteralPath $saved -Destination $destination -Force
    if ((FileHash $saved) -ne (FileHash $destination)) { throw ('Restauração divergente: ' + $relative) }
  }
  Copy-Item -LiteralPath (Join-Path $BackupRoot 'config\.env') -Destination $envFile -Force
  foreach ($service in @('orchestrator','dashboard')) {
    $imageRecord = $script:backupManifest.imageIds.$service
    $imageId = [string]$imageRecord.id
    $reference = [string]$imageRecord.reference
    $null = Invoke-Docker @('image','tag',$imageId,$reference)
  }
}
function Start-AppServices {
  $null = Compose @('up','-d','--no-deps','--pull','never','orchestrator')
  Wait-ServiceHealthy 'orchestrator'
  $null = Compose @('up','-d','--no-deps','--pull','never','dashboard')
  Wait-AppHealth
  $postgresAfter = Get-ServiceSnapshot 'postgres'
  $redisAfter = Get-ServiceSnapshot 'redis'
  if ($postgresAfter.containerId -ne $script:baseline.postgres.containerId -or $redisAfter.containerId -ne $script:baseline.redis.containerId) {
    throw 'O ID do PostgreSQL ou Redis mudou. A operação será revertida.'
  }
  $port = if ($script:envValues['NEXO_DESKTOP_DASHBOARD_PORT']) { $script:envValues['NEXO_DESKTOP_DASHBOARD_PORT'] } else { '3100' }
  $response = Invoke-WebRequest -UseBasicParsing -Uri ('http://127.0.0.1:' + $port + '/api/health') -TimeoutSec 20
  if ($response.StatusCode -ne 200) { throw 'Health HTTP do dashboard não retornou 200.' }
  $orchestrator = Get-ServiceSnapshot 'orchestrator'
  $ready = Invoke-Docker @('exec',$orchestrator.containerId,'node','-e',"fetch('http://127.0.0.1:3001/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))")
}
function Open-Nexo {
  if ($isFixture) { return }
  $explorer = Join-Path $env:SystemRoot 'explorer.exe'
  Start-Process -FilePath $explorer -ArgumentList ('"' + $exeFile + '"') -WindowStyle Hidden
}
function Get-LatestAppliedBackup {
  $backups = Join-Path $programDataRoot 'backups'
  if ($isFixture) { $backups = Join-Path $stateRoot 'backups' }
  $candidates = @()
  foreach ($directory in Get-ChildItem -LiteralPath $backups -Directory -Filter 'hotfix-nomes-1.0.3.1-*' -ErrorAction SilentlyContinue) {
    $manifestPath = Join-Path $directory.FullName 'backup-manifest.json'
    if (Test-Path -LiteralPath $manifestPath) {
      try {
        $candidate = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
        if ($candidate.status -eq 'APPLIED' -and $candidate.project -eq $script:project) {
          $candidates += [pscustomobject]@{ path=$directory.FullName; manifest=$candidate; created=$directory.LastWriteTimeUtc }
        }
      } catch {}
    }
  }
  return $candidates | Sort-Object created -Descending | Select-Object -First 1
}
function New-ApplyBackupPath {
  $root = Join-Path $programDataRoot 'backups'
  if ($isFixture) { $root = Join-Path $stateRoot 'backups' }
  New-Item -ItemType Directory -Force -Path $root | Out-Null
  return Join-Path $root ('hotfix-nomes-1.0.3.1-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
}
function Do-Apply {
  $manifest = Read-HotfixManifest
  Assert-RC1
  if ($InjectHealthFailure -and !$isFixture) { throw 'Falha injetada permitida somente em fixture isolada.' }
  $backupPath = New-ApplyBackupPath
  Write-Status 'Criando backup verificável antes da atualização...'
  Backup-CurrentState $backupPath 'PREPARING'
  try {
    Stop-OnlyNexoApp
    Write-Status 'Pausando temporariamente somente Orchestrator e Dashboard...'
    $null = Compose @('stop','--timeout','45','orchestrator','dashboard')
    $script:servicesStopped = $true
    # Recapture the database and session state after writers have stopped.
    Save-PostgresDump (Join-Path $backupPath 'postgres.dump')
    $sessionBackup = Join-Path $backupPath 'whatsapp'
    if (Test-Path -LiteralPath $sessionBackup) { Remove-Item -LiteralPath $sessionBackup -Recurse -Force }
    $script:backupManifest.sessionFiles = Copy-VerifiedTree (Join-Path $script:dataRoot 'whatsapp') $sessionBackup
    $script:backupManifest.databaseDump.sha256 = FileHash (Join-Path $backupPath 'postgres.dump')
    $script:backupManifest.databaseDump.verified = $true
    $script:backupManifest.status = 'READY'
    Save-BackupManifest $backupPath $script:backupManifest
    $script:backupReady = $true
    $script:mutated = $true
    Install-Payload $manifest
    $script:envValues = Read-EnvMap $envFile
    Write-Status 'Iniciando apenas os serviços de aplicação e validando health...'
    Start-AppServices
    if ($InjectHealthFailure) { throw 'Falha controlada de health para validar rollback automático.' }
    $script:backupManifest.status = 'APPLIED'
    $script:backupManifest.appliedAt = (Get-Date).ToString('o')
    Save-BackupManifest $backupPath $script:backupManifest
    Write-Status 'HOTFIX APLICADO. PostgreSQL, Redis e arquivos de sessão WhatsApp permaneceram intactos.'
    Open-Nexo
  } catch {
    $operationError = $_.Exception.Message
    if ($script:servicesStopped) {
      if ($script:backupReady -or $script:mutated) {
        try {
          Write-Status 'Falha detectada; restaurando os arquivos e as imagens anteriores...'
          $script:backupManifest = Get-Content -LiteralPath (Join-Path $backupPath 'backup-manifest.json') -Raw | ConvertFrom-Json
          Restore-ApplicationFiles $backupPath
          $script:envValues = Read-EnvMap $envFile
          Start-AppServices
          $script:backupManifest.status = 'FAILED_ROLLED_BACK'
          $script:backupManifest | Add-Member -MemberType NoteProperty -Name error -Value $operationError -Force
          Save-BackupManifest $backupPath $script:backupManifest
          throw ('HOTFIX NÃO APLICADO. A versão anterior foi restaurada. Motivo: ' + $operationError)
        } catch {
          if ($_.Exception.Message -like 'HOTFIX NÃO APLICADO.*') { throw }
          Write-Status ('Recuperação automática não confirmada: ' + $_.Exception.Message)
          throw ('HOTFIX FALHOU E A RECUPERAÇÃO AUTOMÁTICA NÃO FOI CONFIRMADA. Backup preservado em: ' + $backupPath)
        }
      } else {
        try {
          $script:envValues = Read-EnvMap $envFile
          $null = Compose @('up','-d','--no-deps','--pull','never','orchestrator','dashboard')
        } catch {}
        throw ('Backup não verificado; nenhuma alteração de arquivos foi feita. Serviços retomados se possível. Motivo: ' + $operationError)
      }
    }
    throw $operationError
  }
}
function Do-Revert {
  $selected = Get-LatestAppliedBackup
  if (!$selected) { throw 'Não foi encontrado backup APPLIED para esta instalação/projeto.' }
  $backupPath = $selected.path
  $script:backupManifest = $selected.manifest
  $script:envValues = Read-EnvMap $envFile
  Assert-TargetVersion
  $fallback = Join-Path $backupPath ('revert-fallback-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
  Secure-Backup $fallback
  Save-ApplicationFiles (Join-Path $fallback 'application')
  Copy-Item -LiteralPath $envFile -Destination (Join-Path $fallback 'config.env') -Force
  $script:revertImages = @{}
  foreach ($service in @('orchestrator','dashboard')) {
    $script:revertImages[$service] = @{ reference=$script:baseline[$service].imageRef; id=$script:baseline[$service].imageId }
  }
  [IO.File]::WriteAllText((Join-Path $fallback 'runtime-images.json'),($script:revertImages | ConvertTo-Json -Depth 5),(New-Object Text.UTF8Encoding($false)))
  try {
    Stop-OnlyNexoApp
    $null = Compose @('stop','--timeout','45','orchestrator','dashboard')
    $script:servicesStopped = $true
    $script:mutated = $true
    Restore-ApplicationFiles $backupPath
    $script:envValues = Read-EnvMap $envFile
    Start-AppServices
    $script:backupManifest.status = 'REVERTED'
    $script:backupManifest | Add-Member -MemberType NoteProperty -Name revertedAt -Value (Get-Date).ToString('o') -Force
    Save-BackupManifest $backupPath $script:backupManifest
    Write-Status 'HOTFIX REVERTIDO. PostgreSQL e sessões WhatsApp foram preservados sem restauração destrutiva.'
    Open-Nexo
  } catch {
    $revertError = $_.Exception.Message
    Write-Status ('Reversão manual interrompida; iniciando recuperação do hotfix: ' + $revertError)
    try {
      foreach ($relative in @('NexoOps.exe','resources\app.asar','resources\deploy\docker-compose.desktop.yml','resources\deploy\build-info.json','resources\deploy\images\manifest.json','resources\deploy\images\nexoops-images.tar.gz')) {
        Copy-Item -LiteralPath (Join-Path (Join-Path $fallback 'application') $relative) -Destination (Join-Path $installRoot $relative) -Force
      }
      Copy-Item -LiteralPath (Join-Path $fallback 'config.env') -Destination $envFile -Force
      $currentImages = Get-Content -LiteralPath (Join-Path $fallback 'runtime-images.json') -Raw | ConvertFrom-Json
      foreach ($service in @('orchestrator','dashboard')) { $null = Invoke-Docker @('image','tag',[string]$currentImages.$service.id,[string]$currentImages.$service.reference) }
      $script:envValues = Read-EnvMap $envFile
      Start-AppServices
      throw 'O rollback manual falhou; o estado 1.0.3.1 foi restaurado.'
    } catch {
      if ($_.Exception.Message -like 'O rollback manual falhou*') { throw }
      throw 'O rollback manual falhou e a recuperação do hotfix não foi confirmada. Backups foram preservados.'
    }
  }
}

try {
  if (!$mutex.WaitOne(0)) { throw 'Já existe uma operação de hotfix em execução.' }
  $script:mutexHeld = $true
  Ensure-DockerEngine
  $script:baseline = @{}
  if ($Mode -eq 'Apply') { Do-Apply } else { Do-Revert }
  exit 0
} catch {
  $safeMessage = $_.Exception.Message -replace '(?i)(password|token|secret|key)=\S+','$1=[REDACTED]'
  Log ('FALHA: ' + $safeMessage)
  Write-Host $safeMessage -ForegroundColor Red
  exit 1
} finally {
  if ($mutex -and $script:mutexHeld) { $mutex.ReleaseMutex(); $script:mutexHeld = $false }
  if ($mutex) { $mutex.Dispose() }
}
