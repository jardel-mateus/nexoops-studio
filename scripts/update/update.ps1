param([Parameter(Mandatory=$true)][string]$Payload, [string]$FixtureRoot, [switch]$InjectHealthFailure, [switch]$NoOpen)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$env:PSModulePath = Join-Path $PSHOME 'Modules'
$targetVersion = [version]'1.0.3.0'
$nativeProgramFiles = if ($env:ProgramW6432) { $env:ProgramW6432 } else { $env:ProgramFiles }
$install = Join-Path $nativeProgramFiles 'NexoOps'
$dataRoot = Join-Path $env:ProgramData 'NexoOps'
$project = 'nexo-desktop'
if ($FixtureRoot) {
  $FixtureRoot = [IO.Path]::GetFullPath($FixtureRoot)
  if (!(Test-Path (Join-Path $FixtureRoot 'update-qa.marker')) -or $FixtureRoot -eq $dataRoot -or $FixtureRoot -eq $install) { throw 'Fixture de teste invalida.' }
  $install = Join-Path $FixtureRoot 'install'; $dataRoot = Join-Path $FixtureRoot 'state'; $project = 'nexo-update-qa'
} elseif ($InjectHealthFailure) { throw 'Injecao de falha permitida somente em fixture isolada.' }
$logDir = Join-Path $dataRoot 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir 'update-1.0.3.log'
function Log([string]$Message) { Add-Content -LiteralPath $log -Encoding UTF8 -Value ((Get-Date -Format o) + ' ' + $Message) }
$script:currentPhase = 'Inicialização'
$script:lastCommand = '(nenhum)'
$script:lastExitCode = 'N/A'
$script:lastStdout = ''
$script:lastStderr = ''
$script:lastSensitiveOutput = $false
function FileHash([string]$Path) {
  $stream = [IO.File]::OpenRead($Path)
  $algorithm = [Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-','') }
  finally { $stream.Dispose(); $algorithm.Dispose() }
}
function Quote-CommandArgument([string]$Value) {
  if ($Value -match '[\s"]') { return '"' + $Value.Replace('"','\"') + '"' }
  return $Value
}
function LogCapturedOutput([string]$Label, [string]$Text, [switch]$SensitiveOutput) {
  if ($SensitiveOutput) { Log ($Label + ': [redigido; saída pode conter credenciais]'); return }
  if ([string]::IsNullOrWhiteSpace($Text)) { Log ($Label + ': (vazio)'); return }
  $safeText = $Text.Trim()
  if ($safeText.Length -gt 32768) { $safeText = $safeText.Substring(0,32768) + "`r`n[saída truncada após 32768 caracteres]" }
  foreach ($line in ($safeText -split "`r?`n")) { Log ($Label + ': ' + $line) }
}
function LogLastCommand([switch]$SensitiveOutput) {
  Log ('ETAPA: ' + $script:currentPhase)
  Log ('COMANDO: ' + $script:lastCommand)
  Log ('EXIT CODE: ' + $script:lastExitCode)
  LogCapturedOutput 'STDOUT' $script:lastStdout -SensitiveOutput:$SensitiveOutput
  LogCapturedOutput 'STDERR' $script:lastStderr -SensitiveOutput:$SensitiveOutput
}
function Set-Operation([string]$Description) {
  $script:lastCommand = $Description
  $script:lastExitCode = 'N/A'
  $script:lastStdout = ''
  $script:lastStderr = ''
  $script:lastSensitiveOutput = $false
}
function Phase([string]$Message) {
  $script:currentPhase = $Message
  Log $Message
  Write-Output $Message
}
function InvokeCaptured([string]$Executable, [string[]]$Arguments, [int[]]$SuccessCodes = @(0), [switch]$Quiet, [switch]$SensitiveOutput) {
  $displayArgs = ($Arguments | ForEach-Object { Quote-CommandArgument ([string]$_) }) -join ' '
  $script:lastCommand = (Split-Path $Executable -Leaf) + ' ' + $displayArgs
  $script:lastExitCode = 'N/A'
  $script:lastStdout = ''
  $script:lastStderr = ''
  $script:lastSensitiveOutput = [bool]$SensitiveOutput
  $stdoutPath = [IO.Path]::GetTempFileName()
  $stderrPath = [IO.Path]::GetTempFileName()
  $previousPreference = $ErrorActionPreference
  $code = -1
  $launchError = $null
  try {
    $ErrorActionPreference = 'Continue'
    & $Executable @Arguments 1> $stdoutPath 2> $stderrPath
    $code = $LASTEXITCODE
  } catch {
    $launchError = $_.Exception.Message
  } finally {
    $ErrorActionPreference = $previousPreference
  }
  try {
    $script:lastStdout = [IO.File]::ReadAllText($stdoutPath)
    $script:lastStderr = [IO.File]::ReadAllText($stderrPath)
  } finally {
    Remove-Item -LiteralPath $stdoutPath,$stderrPath -Force -ErrorAction SilentlyContinue
  }
  if ($launchError) { $script:lastStderr = ($script:lastStderr + "`r`n" + $launchError).Trim() }
  $script:lastExitCode = [string]$code
  if (!$Quiet -or $code -notin $SuccessCodes) { LogLastCommand -SensitiveOutput:$SensitiveOutput }
  if ($code -notin $SuccessCodes) { throw ('Comando falhou com exit code ' + $code + ': ' + (Split-Path $Executable -Leaf)) }
  return $script:lastStdout.Trim()
}
function Run([string[]]$Arguments, [switch]$Quiet, [switch]$SensitiveOutput) {
  return InvokeCaptured -Executable $script:docker -Arguments $Arguments -SuccessCodes @(0) -Quiet:$Quiet -SensitiveOutput:$SensitiveOutput
}
function Compose([string[]]$Arguments, [switch]$Quiet) {
  return Run -Arguments (@('compose','--project-name',$project,'--env-file',$envFile,'-f',$composeFile) + $Arguments) -Quiet:$Quiet
}
function CopyTree([string]$From, [string]$To) {
  New-Item -ItemType Directory -Force -Path $To | Out-Null
  $robocopy = Join-Path $env:SystemRoot 'System32\robocopy.exe'
  $null = InvokeCaptured -Executable $robocopy -Arguments @($From,$To,'/E','/COPY:DAT','/R:1','/W:1','/XJ','/NFL','/NDL','/NJH','/NJS','/NP') -SuccessCodes @(0,1,2,3,4,5,6,7)
}
function WaitHealthy {
  $deadline = (Get-Date).AddSeconds(120)
  $attempt = 0
  do {
    $attempt++
    $all = $true
    $health = [ordered]@{}
    foreach ($service in @('postgres','redis','orchestrator','dashboard')) {
      try {
        $id = (Compose @('ps','-q',$service) -Quiet).Trim()
        if (!$id) { $health[$service] = 'missing'; $all = $false; continue }
        $status = (Run @('inspect','--format','{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}',$id) -Quiet).Trim()
        $health[$service] = $status
        if ($status -ne 'healthy') { $all = $false }
      } catch { $health[$service] = 'error'; $all = $false }
    }
    Log ('HEALTH attempt=' + $attempt + ' postgres=' + $health.postgres + ' redis=' + $health.redis + ' orchestrator=' + $health.orchestrator + ' dashboard=' + $health.dashboard)
    if ($all) { return }
    Start-Sleep -Seconds 5
  } while ((Get-Date) -lt $deadline)
  throw 'Timeout de 120 segundos: postgres/redis/orchestrator/dashboard não ficaram healthy.'
}
function Snapshot {
  $pg = Compose @('ps','-q','postgres'); if (!$pg) { throw 'PostgreSQL nao encontrado.' }
  $null = Run @('exec',$pg,'sh','-c','pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc -f /tmp/nexo-update-backup.dump')
  $null = Run @('exec',$pg,'pg_restore','--list','/tmp/nexo-update-backup.dump')
  $null = Run @('cp',($pg + ':/tmp/nexo-update-backup.dump'),(Join-Path $backup 'postgres.dump'))
  if ((Get-Item (Join-Path $backup 'postgres.dump')).Length -lt 100) { throw 'Dump invalido.' }
  $redis = Compose @('ps','-q','redis'); if (!$redis) { throw 'Redis nao encontrado.' }
  $null = Run @('exec',$redis,'redis-cli','SAVE')
  CopyTree (Join-Path $dataRoot 'config') (Join-Path $backup 'config')
  foreach ($directory in @('whatsapp','media','redis','ai-models')) {
    $from = Join-Path (Join-Path $dataRoot 'data') $directory
    if (Test-Path $from) { CopyTree $from (Join-Path $backup ('data\' + $directory)) }
  }
}
$mutated = $false; $backupReady = $false; $backup = $null; $fileRecords = @(); $oldImages = @{}; $registryRecords = @()
$mutex = New-Object Threading.Mutex($false, ('Global\NexoOpsUpdate103-' + $project))
if (!$mutex.WaitOne(0)) { throw 'Outra atualizacao esta em andamento.' }
try {
  Phase 'Preparando atualizacao...'
  Log ('Updater process: ' + ([IntPtr]::Size * 8) + ' bits; install: ' + $install)
  if (!(Test-Path (Join-Path $install 'NexoOps.exe'))) { throw 'Instalacao existente nao encontrada. Este arquivo nao e um instalador novo.' }
  if (!$FixtureRoot) {
    $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    if (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Execute como administrador.' }
  }
  $version = [version](Get-Item (Join-Path $install 'NexoOps.exe')).VersionInfo.ProductVersion
  Log ('Versao encontrada: ' + $version)
  if ($version -gt $targetVersion) { throw 'Downgrade bloqueado: existe uma versao superior a 1.0.3.' }
  if ($version -lt [version]'1.0.2.0') { throw 'Este patch requer Nexo Ops 1.0.2.0 ou 1.0.3.0.' }
  $registryRoots = if ($FixtureRoot) { @('HKCU:\Software\NexoOpsUpdateQA') } else { @('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall','HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall') }
  $uninstaller = Join-Path $install 'Uninstall NexoOps.exe'
  Get-ChildItem $registryRoots -ErrorAction SilentlyContinue | ForEach-Object {
    $entry = Get-ItemProperty $_.PSPath
    if ($entry.DisplayName -match '^Nexo Ops(?: \d+\.\d+\.\d+(?:\.\d+)?)?$' -and $entry.UninstallString -and $entry.UninstallString.StartsWith(('"' + $uninstaller + '"'),[StringComparison]::OrdinalIgnoreCase)) {
      $script:registryRecords += @{ path=$_.PSPath; displayName=$entry.DisplayName; displayVersion=$entry.DisplayVersion }
    }
  }
  $composeFile = Join-Path $install 'resources\deploy\docker-compose.desktop.yml'
  $envFile = Join-Path $dataRoot 'config\.env'
  if (!(Test-Path $composeFile) -or !(Test-Path $envFile)) { throw 'Deploy/configuracao existente nao encontrado.' }
  $envValues = @{}
  Get-Content -LiteralPath $envFile | ForEach-Object { if ($_ -match '^([A-Z_0-9]+)=(.*)$') { $envValues[$matches[1]] = $matches[2].Trim('"') } }
  if ($envValues.ContainsKey('NEXO_DESKTOP_PROJECT_NAME') -and !$FixtureRoot) { $project = $envValues['NEXO_DESKTOP_PROJECT_NAME'] }
  $dockerCommand = Get-Command docker.exe -ErrorAction SilentlyContinue
  $script:docker = if ($dockerCommand) { $dockerCommand.Source } else { Join-Path $nativeProgramFiles 'Docker\Docker\resources\bin\docker.exe' }
  if (!(Test-Path $script:docker)) { throw 'Docker existente nao encontrado.' }
  try { $null = Run @('info','--format','{{.OSType}}') } catch {
    $desktopExe = Join-Path $nativeProgramFiles 'Docker\Docker\Docker Desktop.exe'
    if (!(Test-Path $desktopExe)) { throw 'Docker Engine indisponivel.' }
    Start-Process -FilePath $desktopExe -WindowStyle Hidden
    $ready = $false; $deadline = (Get-Date).AddMinutes(5)
    do { Start-Sleep -Seconds 3; try { $null = Run @('info','--format','{{.OSType}}'); $ready = $true } catch {} } while (!$ready -and (Get-Date) -lt $deadline)
    if (!$ready) { throw 'Docker Engine nao iniciou.' }
  }
  $manifest = Get-Content (Join-Path $Payload 'manifest.json') -Raw | ConvertFrom-Json
  foreach ($file in $manifest.files) {
    $full = [IO.Path]::GetFullPath((Join-Path (Join-Path $Payload 'files') $file.path))
    $prefix = [IO.Path]::GetFullPath((Join-Path $Payload 'files')) + '\'
    if (!$full.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { throw 'Manifesto invalido.' }
    if ((FileHash $full) -ne $file.sha256) { throw ('Payload corrompido: ' + $file.path) }
  }
  foreach ($service in @('orchestrator','dashboard')) {
    $id = Compose @('ps','-a','-q',$service); if (!$id) { throw ('Container existente ausente: ' + $service) }
    $oldImages[$service] = Run @('inspect','--format','{{.Image}}',$id)
  }
  $free = (Get-PSDrive -Name ([IO.Path]::GetPathRoot($dataRoot).Substring(0,1))).Free
  $copyBytes = ($manifest.files | Measure-Object -Property sizeBytes -Sum).Sum
  $persistentBytes = (Get-ChildItem (Join-Path $dataRoot 'data') -File -Recurse -ErrorAction Stop | Measure-Object -Property Length -Sum).Sum
  if ($free -lt ($copyBytes * 3 + $persistentBytes * 2 + 8GB)) { throw 'Espaco insuficiente para backup e atualizacao segura.' }
  Phase 'Criando backup...'
  $backup = Join-Path $dataRoot ('backups\update-1.0.3-' + (Get-Date -Format 'yyyy-MM-dd-HHmmss-fff'))
  New-Item -ItemType Directory -Path $backup -Force | Out-Null
  if (!$FixtureRoot) { $null = & icacls.exe $backup /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F'; if ($LASTEXITCODE -ne 0) { throw 'Nao foi possivel restringir o acesso ao backup.' } }
  try {
    Snapshot
    foreach ($file in $manifest.files) {
      $target = Join-Path $install $file.path; $exists = Test-Path -LiteralPath $target
      $record = @{ path=$file.path; existed=$exists; sha256=$null }
      if ($exists) {
        $saved = Join-Path (Join-Path $backup 'application') $file.path
        Set-Operation ('Copiar backup do arquivo: ' + $file.path)
        New-Item -ItemType Directory -Force -Path (Split-Path $saved) | Out-Null
        Copy-Item -LiteralPath $target -Destination $saved -Force
        $record.sha256 = FileHash $target
        if ((FileHash $saved) -ne $record.sha256) { throw 'Backup de arquivos divergente.' }
      }
      $fileRecords += $record
    }
    foreach ($service in @('orchestrator','dashboard')) {
      try { $null = Run @('image','inspect',$oldImages[$service]) }
      catch {
        # Containerd can discard an untagged image manifest after a same-tag rebuild.
        # Capture the actual running application, never substitute the new tag.
        $container = Compose @('ps','-a','-q',$service)
        if (!$container) { throw ('Container de rollback ausente: ' + $service) }
        $rollbackTag = 'nexoops/rollback-' + $service + ':' + (Get-Date -Format 'yyyyMMddHHmmssfff')
        try { $null = Run @('commit','--pause=false',$container,$rollbackTag) }
        catch {
          # A missing parent manifest can also prevent commit. Export the actual
          # root filesystem; persistent mounts have separate verified backups.
          $config = (Run -Arguments @('inspect',$container) -SensitiveOutput | ConvertFrom-Json)[0].Config
          $rootfs = Join-Path $backup ($service + '-rootfs.tar')
          $null = Run @('export','--output',$rootfs,$container)
          $importArgs = @('import')
          foreach ($environmentEntry in $config.Env) {
            $separator = $environmentEntry.IndexOf('=')
            if ($separator -lt 1) { throw 'Configuração de ambiente inválida no backup.' }
            $key = $environmentEntry.Substring(0,$separator)
            $value = $environmentEntry.Substring($separator + 1) | ConvertTo-Json -Compress
            $importArgs += @('--change',('ENV ' + $key + '=' + $value))
          }
          if ($config.Entrypoint) { $importArgs += @('--change',('ENTRYPOINT ' + (ConvertTo-Json -InputObject @($config.Entrypoint) -Compress))) }
          if ($config.Cmd) { $importArgs += @('--change',('CMD ' + (ConvertTo-Json -InputObject @($config.Cmd) -Compress))) }
          if ($config.WorkingDir) { $importArgs += @('--change',('WORKDIR ' + $config.WorkingDir)) }
          if ($config.User) { $importArgs += @('--change',('USER ' + $config.User)) }
          $importArgs += @($rootfs,$rollbackTag)
          $null = Run $importArgs
          Log ('Imagem de rollback recuperada do filesystem real: ' + $service)
        }
        $oldImages[$service] = Run @('image','inspect','--format','{{.Id}}',$rollbackTag)
        Log ('Imagem de rollback capturada do container existente: ' + $service)
      }
    }
    $null = Run @('save','-o',(Join-Path $backup 'previous-images.tar'),$oldImages['orchestrator'],$oldImages['dashboard'])
    @{ version=$version.ToString(); files=$fileRecords; images=$oldImages; project=$project; registry=$registryRecords } | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $backup 'rollback.json') -Encoding UTF8
    $backupReady = $true
  } catch { Log $_.Exception.Message; throw 'Não foi possível criar o backup. Nenhuma alteração foi realizada.' }
  Phase 'Parando servicos...'
  $mutated = $true
  Set-Operation 'Encerrar somente o processo NexoOps.exe desta instalação'
  Get-Process NexoOps -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.Equals((Join-Path $install 'NexoOps.exe'), [StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force
  $null = Compose @('stop','--timeout','60','orchestrator','dashboard')
  # A second snapshot after writers stop makes DB/files/Redis consistent with the update boundary.
  Snapshot
  Phase 'Atualizando Nexo Ops...'
  $bundle = Join-Path (Join-Path $Payload 'files') $manifest.bundle
  $loadOutput = Run @('load','-i',$bundle)
  Log ('DOCKER LOAD OUTPUT: ' + ($loadOutput -replace "`r?`n", ' | '))
  foreach ($image in $manifest.images) {
    $tags = Run @('image','inspect','--format','{{json .RepoTags}}',$image.tag) | ConvertFrom-Json
    if ($tags -notcontains $image.tag) { throw ('Tag esperada não foi carregada: ' + $image.tag) }
    $actualDiffIds = ConvertFrom-Json -InputObject (Run @('image','inspect','--format','{{json .RootFS.Layers}}',$image.tag))
    $expectedDiffIds = @($image.rootfsDiffIds)
    if ($actualDiffIds.Count -ne $expectedDiffIds.Count) {
      throw ('Conteúdo da imagem divergente: ' + $image.tag + '; camadas esperadas=' + $expectedDiffIds.Count + '; recebidas=' + $actualDiffIds.Count)
    }
    for ($layerIndex = 0; $layerIndex -lt $expectedDiffIds.Count; $layerIndex++) {
      if ($actualDiffIds[$layerIndex] -ne $expectedDiffIds[$layerIndex]) {
        throw ('Conteúdo da imagem divergente: ' + $image.tag + '; camada=' + $layerIndex + '; esperada=' + $expectedDiffIds[$layerIndex] + '; recebida=' + $actualDiffIds[$layerIndex])
      }
    }
    $actualBuildEnv = ConvertFrom-Json -InputObject (Run @('image','inspect','--format','{{json .Config.Env}}',$image.tag))
    foreach ($requiredEnv in @($image.buildIdentityEnv)) {
      if ($requiredEnv -and $actualBuildEnv -notcontains $requiredEnv) {
        throw ('Identidade da imagem divergente: ' + $image.tag + '; esperado=' + $requiredEnv)
      }
    }
    $actualId = Run @('image','inspect','--format','{{.Id}}',$image.tag)
    if ($actualId -ne $image.id) {
      Log ('Aviso: ID reportado pelo Docker difere do digest de configuração empacotado; conteúdo confirmado por RootFS e identidade de build. tag=' + $image.tag + ' pacote=' + $image.id + ' docker=' + $actualId)
    } else {
      Log ('Imagem verificada: ' + $image.tag + ' id=' + $actualId)
    }
  }
  foreach ($file in $manifest.files) {
    $target = Join-Path $install $file.path
    Set-Operation ('Copiar payload para instalação: ' + $file.path)
    New-Item -ItemType Directory -Force -Path (Split-Path $target) | Out-Null
    Copy-Item -LiteralPath (Join-Path (Join-Path $Payload 'files') $file.path) -Destination $target -Force
  }
  Set-Operation 'Atualizar versão de imagem no arquivo .env'
  $config = [IO.File]::ReadAllText($envFile)
  if ($config -match '(?m)^NEXOOPS_IMAGE_VERSION=') { $config = [regex]::Replace($config,'(?m)^NEXOOPS_IMAGE_VERSION=.*$','NEXOOPS_IMAGE_VERSION=1.0.3') }
  else { $config += "`r`nNEXOOPS_IMAGE_VERSION=1.0.3`r`n" }
  [IO.File]::WriteAllText($envFile,$config,(New-Object Text.UTF8Encoding($false)))
  Phase 'Iniciando servicos...'
  $null = Compose @('up','-d','--no-deps','--pull','never','orchestrator','dashboard')
  Phase 'Verificando sistema...'
  if ($InjectHealthFailure) { throw 'Falha de health injetada na fixture.' }
  WaitHealthy
  $port = if ($envValues.ContainsKey('NEXO_DESKTOP_DASHBOARD_PORT')) { $envValues['NEXO_DESKTOP_DASHBOARD_PORT'] } else { '3100' }
  $response = Invoke-WebRequest -UseBasicParsing -Uri ('http://127.0.0.1:' + $port + '/api/health') -TimeoutSec 30
  if ($response.StatusCode -ne 200) { throw 'Dashboard HTTP indisponivel.' }
  if ([version](Get-Item (Join-Path $install 'NexoOps.exe')).VersionInfo.ProductVersion -ne $targetVersion) { throw 'Versao do executavel incorreta.' }
  foreach ($record in $registryRecords) {
    Set-ItemProperty $record.path DisplayVersion '1.0.3'
    Set-ItemProperty $record.path DisplayName ([regex]::Replace($record.displayName,'\d+\.\d+\.\d+(?:\.\d+)?$','1.0.3'))
  }
  Phase 'Nexo Ops atualizado com sucesso para 1.0.3.'
  if (!$NoOpen) { Start-Process -FilePath (Join-Path $install 'NexoOps.exe') -WindowStyle Normal }
  exit 0
} catch {
  LogLastCommand -SensitiveOutput:$script:lastSensitiveOutput
  Log ('ERRO: ' + $_.Exception.Message)
  if ($mutated -and $backupReady) {
    try {
      Phase 'Restaurando versao anterior...'
      $null = Compose @('stop','--timeout','60','orchestrator','dashboard')
      $null = Run @('load','-i',(Join-Path $backup 'previous-images.tar'))
      foreach ($record in $fileRecords) {
        $target = Join-Path $install $record.path
        if ($record.existed) { Copy-Item -LiteralPath (Join-Path (Join-Path $backup 'application') $record.path) -Destination $target -Force }
        elseif (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Force }
      }
      Copy-Item -LiteralPath (Join-Path $backup 'config\.env') -Destination $envFile -Force
      foreach ($record in $registryRecords) {
        Set-ItemProperty $record.path DisplayVersion $record.displayVersion
        Set-ItemProperty $record.path DisplayName $record.displayName
      }
      # Restore the exact old image IDs, even if tags were repointed externally.
      $oldVersion = $envValues['NEXOOPS_IMAGE_VERSION']; if (!$oldVersion) { $oldVersion = '1.0.2' }
      foreach ($service in @('orchestrator','dashboard')) { $null = Run @('tag',$oldImages[$service],('nexoops/' + $service + ':' + $oldVersion)) }
      $null = Compose @('up','-d','--no-deps','--pull','never','orchestrator','dashboard')
      WaitHealthy
      $finalError = 'A atualização não pôde ser concluída. A versão anterior foi restaurada.'
      Phase $finalError
    } catch { LogLastCommand -SensitiveOutput:$script:lastSensitiveOutput; Log ('ROLLBACK FALHOU: ' + $_.Exception.Message); $finalError = 'A atualização e a recuperação automática falharam. Backup preservado em: ' + $backup; Phase $finalError }
  } else { $finalError = $_.Exception.Message; Phase $finalError }
  Set-Content -LiteralPath (Join-Path $Payload 'result.txt') -Value $finalError -Encoding Unicode
  exit 1
} finally { $mutex.ReleaseMutex(); $mutex.Dispose() }
