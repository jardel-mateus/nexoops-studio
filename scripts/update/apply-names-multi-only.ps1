[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][string]$PayloadZip,
  [switch]$SelfTest,
  [string]$InstallDir="",
  [string]$ProgramDataDir=""
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
Add-Type -AssemblyName System.IO.Compression.FileSystem

$Version = "1.0.2-names-multi-only-r2"
$BaseImage = "nexoops/orchestrator:1.0.2-final"
$PreviousTargetImage = "nexoops/orchestrator:1.0.2-names-multi-only"
$TargetImage = "nexoops/orchestrator:$Version"
$Stage = Join-Path ([IO.Path]::GetTempPath()) ("nexo-names-multi-only-" + [guid]::NewGuid().ToString("N"))
$Payload = Join-Path $Stage "payload"
$script:LogPaths = New-Object 'System.Collections.Generic.List[string]'
$script:LogPaths.Add((Join-Path ([IO.Path]::GetTempPath()) "nexoops-names-multi-only.log"))

function Log([string]$Message) {
  $line = ((Get-Date).ToUniversalTime().ToString("o") + " " + $Message)
  foreach ($path in @($script:LogPaths)) {
    try {
      $dir = Split-Path -Parent $path
      if ($dir) { New-Item -ItemType Directory -Force -Path $dir -ErrorAction SilentlyContinue | Out-Null }
      Add-Content -LiteralPath $path -Value $line -Encoding UTF8 -ErrorAction SilentlyContinue
    } catch {}
  }
}

function Hash([string]$Path) { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() }

function Docker([string]$Exe, [string[]]$Arguments) {
  Log ("DOCKER " + ($Arguments -join " "))
  $psi = [Diagnostics.ProcessStartInfo]::new()
  $psi.FileName = $Exe
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.Arguments = (($Arguments | ForEach-Object { '"' + ([string]$_).Replace('"','\"') + '"' }) -join ' ')
  $process = [Diagnostics.Process]::new()
  $process.StartInfo = $psi
  if (-not $process.Start()) { throw "Não foi possível iniciar o Docker CLI." }
  $stdout = $process.StandardOutput.ReadToEndAsync()
  $stderr = $process.StandardError.ReadToEndAsync()
  $process.WaitForExit()
  $text = (($stdout.Result + [Environment]::NewLine + $stderr.Result).Trim())
  $code = $process.ExitCode
  $process.Dispose()
  if ($code -ne 0) { throw $text }
  return $text
}

function FindDocker {
  $command = Get-Command docker.exe -CommandType Application -ErrorAction SilentlyContinue
  if ($command) { return $command.Source }
  foreach ($root in @($env:ProgramW6432, $env:ProgramFiles, [Environment]::GetEnvironmentVariable("ProgramFiles(x86)"))) {
    if ($root) {
      $path = Join-Path $root "Docker\Docker\resources\bin\docker.exe"
      if (Test-Path -LiteralPath $path) { return $path }
    }
  }
  throw "Docker não está disponível."
}

function FindInstall {
  foreach ($path in @($InstallDir, (Join-Path $env:ProgramW6432 "NexoOps"), (Join-Path $env:ProgramFiles "NexoOps"), (Join-Path $env:ProgramFiles "Nexo Ops"))) {
    if ($path -and (Test-Path (Join-Path $path "resources\deploy\docker-compose.desktop.yml"))) {
      return [IO.Path]::GetFullPath($path)
    }
  }
  throw "Instalação Nexo Ops não encontrada."
}

function FindData {
  if ($ProgramDataDir) { return [IO.Path]::GetFullPath($ProgramDataDir) }
  foreach ($name in @("NexoOps", "Nexo Ops")) {
    $path = Join-Path $env:ProgramData $name
    if (Test-Path (Join-Path $path "config\.env")) { return [IO.Path]::GetFullPath($path) }
  }
  throw "Dados persistentes Nexo Ops não encontrados."
}

function ProjectName([string]$ComposeText) {
  $match = [regex]::Match($ComposeText, '(?m)^\s*name:\s*([^\s#]+)')
  if ($match.Success) { return $match.Groups[1].Value }
  return "nexo-desktop"
}

function ReadEnv([string]$Path) {
  $values = @{}
  if (Test-Path -LiteralPath $Path) {
    foreach ($line in Get-Content -LiteralPath $Path -ErrorAction SilentlyContinue) {
      if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$') {
        $value = $matches[2].Trim()
        if (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'"))) {
          $value = $value.Substring(1, $value.Length - 2)
        }
        $values[$matches[1]] = $value
      }
    }
  }
  return $values
}

function ExpandComposeVariables([string]$Value, [hashtable]$Values) {
  return [regex]::Replace($Value, '\$\{(?<name>[A-Za-z_][A-Za-z0-9_]*)(?::-(?<default>[^}]*))?\}', {
    param($match)
    $name = $match.Groups['name'].Value
    if ($Values.ContainsKey($name) -and [string]$Values[$name]) { return [string]$Values[$name] }
    return $match.Groups['default'].Value
  })
}

function ResolveOrchestratorImage([string]$ComposeText, [hashtable]$EnvValues) {
  $match = [regex]::Match($ComposeText, '(?m)^\s*image:\s*(nexoops/orchestrator:[^\s#]+)')
  if (-not $match.Success) { throw "Imagem do Orchestrator não encontrada no compose." }
  $raw = $match.Groups[1].Value
  return [pscustomobject]@{ Raw = $raw; Resolved = (ExpandComposeVariables $raw $EnvValues) }
}

function WaitHealthy([string]$DockerExe, [string]$Project, [string]$EnvPath, [string]$ComposePath) {
  $until = (Get-Date).AddSeconds(90)
  $runningSince = $null
  $id = $null
  do {
    try {
      $id = (Docker $DockerExe @("compose", "--project-name", $Project, "--env-file", $EnvPath, "-f", $ComposePath, "ps", "-q", "orchestrator")).Trim()
      if ($id) {
        $state = (Docker $DockerExe @("inspect", "--format", "{{.State.Status}}|{{.State.ExitCode}}|{{.State.Error}}", $id)).Trim()
        if ($state.StartsWith("running|")) {
          if (-not $runningSince) { $runningSince = Get-Date }
          if (((Get-Date) - $runningSince).TotalSeconds -ge 15) { return }
        } else {
          $runningSince = $null
          Log ("ORCHESTRATOR_STATE " + $state)
        }
      }
    } catch { Log ("ORCHESTRATOR_WAIT_ERROR " + $_.Exception.Message) }
    Start-Sleep 2
  } while ((Get-Date) -lt $until)
  if ($id) { try { Log ("ORCHESTRATOR_LOG " + (Docker $DockerExe @("logs", "--tail", "100", $id))) } catch {} }
  throw "Orchestrator não permaneceu running."
}

$backup = $null
$composePath = $null
$envPath = $null
$docker = $null
$project = "nexo-desktop"
$changed = $false

try {
  New-Item -ItemType Directory -Force -Path $Stage | Out-Null
  Expand-Archive -LiteralPath $PayloadZip -DestinationPath $Payload -Force
  $manifest = Get-Content (Join-Path $Payload "manifest.json") -Raw | ConvertFrom-Json
  $contextZip = Join-Path $Payload "orchestrator-context.zip"
  if ($manifest.version -ne $Version) { throw "Payload incompatível; versão inesperada." }
  if ((Hash $contextZip) -ne [string]$manifest.sha256) { throw "Hash do contexto inválido." }
  if ($SelfTest) { Log "SELFTEST PASS"; exit 0 }

  $install = FindInstall
  $data = FindData
  $stableLog = Join-Path $data "updates\names-multi-only.log"
  if (-not $script:LogPaths.Contains($stableLog)) { $script:LogPaths.Add($stableLog) }
  Log ("INSTALL=$install DATA=$data")
  $envPath = Join-Path $data "config\.env"
  $composePath = Join-Path $install "resources\deploy\docker-compose.desktop.yml"
  $docker = FindDocker
  $composeText = Get-Content -LiteralPath $composePath -Raw
  $project = ProjectName $composeText
  $envValues = ReadEnv $envPath
  $imageInfo = ResolveOrchestratorImage $composeText $envValues
  $active = $imageInfo.Resolved
  Log ("PROJECT=$project ACTIVE_IMAGE=$active BASE_REQUIRED=$BaseImage TARGET=$TargetImage")
  if ((Docker $docker @("info", "--format", "{{.OSType}}")).Trim() -ne "linux") { throw "Docker Engine Linux não está pronto." }
  # A segunda execução após uma instalação bem-sucedida é recuperação, não
  # incompatibilidade. Recriar somente o Orchestrator torna o setup idempotente
  # sem alterar compose, banco, Redis ou sessões.
  if ($active -eq $TargetImage) {
    Docker $docker @("image", "inspect", $TargetImage) | Out-Null
    Docker $docker @("compose", "--project-name", $project, "--env-file", $envPath, "-f", $composePath, "up", "-d", "--no-build", "--no-deps", "--force-recreate", "orchestrator") | Out-Null
    WaitHealthy $docker $project $envPath $composePath
    Log "UPDATE PASS EXISTING_TARGET_RECOVERY"
    exit 0
  }
  if ($active -ne $BaseImage -and $active -ne $PreviousTargetImage) { throw "Base incompatível: esperado $BaseImage ou $PreviousTargetImage, encontrado $active. Reinstale a base Golden antes deste delta." }
  Docker $docker @("image", "inspect", $BaseImage) | Out-Null
  $running = (Docker $docker @("compose", "--project-name", $project, "--env-file", $envPath, "-f", $composePath, "ps", "-q", "orchestrator")).Trim()
  if (-not $running) { throw "Orchestrator não está em execução; a base não foi alterada." }
  $runningImage = (Docker $docker @("inspect", "--format", "{{.Config.Image}}", $running)).Trim()
  if ($runningImage -ne $BaseImage -and $runningImage -ne $PreviousTargetImage) { throw "Container divergente: esperado $BaseImage ou $PreviousTargetImage, encontrado $runningImage." }

  $backup = Join-Path $data ("backups\names-multi-only-" + (Get-Date -Format "yyyyMMdd-HHmmss"))
  New-Item -ItemType Directory -Force -Path $backup | Out-Null
  Copy-Item -LiteralPath $composePath -Destination (Join-Path $backup "docker-compose.desktop.yml") -Force
  Copy-Item -LiteralPath $envPath -Destination (Join-Path $backup ".env") -Force
  $updateRoot = Join-Path $data "updates\Names-Multi-Only"
  $context = Join-Path $updateRoot "orchestrator"
  if (Test-Path -LiteralPath $context) { Remove-Item -LiteralPath $context -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $context | Out-Null
  Expand-Archive -LiteralPath $contextZip -DestinationPath $context -Force

  Docker $docker @("build", "--progress=plain", "--no-cache", "--pull=false", "--network", "none", "--tag", $TargetImage, "--build-arg", "BASE_IMAGE=$BaseImage", "--file", (Join-Path $context "Dockerfile"), $context) | Out-Null
  $replacement = "image: $TargetImage"
  $updatedCompose = [regex]::Replace($composeText, '(?m)^(\s*image:\s*)nexoops/orchestrator:[^\s#]+', ('$1' + $TargetImage), 1)
  if ($updatedCompose -eq $composeText) { throw "Não foi possível atualizar somente a imagem do Orchestrator." }
  [IO.File]::WriteAllText($composePath, $updatedCompose, [Text.UTF8Encoding]::new($false))
  $changed = $true
  Docker $docker @("compose", "--project-name", $project, "--env-file", $envPath, "-f", $composePath, "up", "-d", "--no-build", "--no-deps", "--force-recreate", "orchestrator") | Out-Null
  WaitHealthy $docker $project $envPath $composePath
  Log ("UPDATE PASS BACKUP=$backup")
  exit 0
} catch {
  Log ("UPDATE FAIL " + $_.Exception.Message)
  try {
    if ($changed -and $backup -and $composePath) {
      Copy-Item -LiteralPath (Join-Path $backup "docker-compose.desktop.yml") -Destination $composePath -Force
      if ($docker) { Docker $docker @("compose", "--project-name", $project, "--env-file", $envPath, "-f", $composePath, "up", "-d", "--no-build", "--no-deps", "--force-recreate", "orchestrator") | Out-Null }
      Log "ROLLBACK PASS"
    }
  } catch { Log ("ROLLBACK FAIL " + $_.Exception.Message) }
  exit 1
} finally {
  if (Test-Path -LiteralPath $Stage) { Remove-Item -LiteralPath $Stage -Recurse -Force -ErrorAction SilentlyContinue }
}
