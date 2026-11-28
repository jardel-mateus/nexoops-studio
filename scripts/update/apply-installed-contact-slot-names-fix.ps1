[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$PayloadZip,
  [switch]$SelfTest,
  [string]$InstallDir = "",
  [string]$ProgramDataDir = ""
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
Add-Type -AssemblyName System.IO.Compression.FileSystem

$Version = "1.0.2-contact-slot-names-fix"
$BaseOrchestrator = "nexoops/orchestrator:1.0.2-final"
$TargetOrchestrator = "nexoops/orchestrator:$Version"
$stage = Join-Path ([IO.Path]::GetTempPath()) ("nexo-contact-slot-names-" + [guid]::NewGuid().ToString("N"))
$payload = Join-Path $stage "payload"
$log = Join-Path ([IO.Path]::GetTempPath()) "nexoops-contact-slot-names-fix.log"

function Log([string]$Message) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f [DateTime]::UtcNow.ToString("o"), $Message) -Encoding UTF8 }
function Hash([string]$Path) {
  $a = [Security.Cryptography.SHA256]::Create(); $s = [IO.File]::OpenRead($Path)
  try { return ([BitConverter]::ToString($a.ComputeHash($s))).Replace('-', '').ToLowerInvariant() }
  finally { $s.Dispose(); $a.Dispose() }
}
function Docker([string]$DockerPath, [string[]]$Arguments) {
  Log ("DOCKER " + ($Arguments -join " "))
  $psi = [Diagnostics.ProcessStartInfo]::new(); $psi.FileName = $DockerPath; $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
  $psi.Arguments = (($Arguments | ForEach-Object { '"' + ([string]$_).Replace('"', '\"') + '"' }) -join ' ')
  $p = [Diagnostics.Process]::new(); $p.StartInfo = $psi
  if (-not $p.Start()) { throw "Não foi possível iniciar o Docker CLI." }
  $out = $p.StandardOutput.ReadToEndAsync(); $err = $p.StandardError.ReadToEndAsync(); $p.WaitForExit()
  $text = (($out.Result + [Environment]::NewLine + $err.Result).Trim()); $code = $p.ExitCode; $p.Dispose()
  if ($code -ne 0) { throw $text }
  return $text
}
function Find-Docker {
  $cmd = Get-Command docker.exe -CommandType Application -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($root in @(${env:ProgramW6432}, ${env:ProgramFiles}, ${env:ProgramFiles(x86)})) {
    if ($root) { $p = Join-Path $root "Docker\Docker\resources\bin\docker.exe"; if (Test-Path $p -PathType Leaf) { return [IO.Path]::GetFullPath($p) } }
  }
  throw "Docker não está disponível."
}
function Find-InstallDir {
  $candidates = @($InstallDir, (Join-Path ${env:ProgramW6432} "NexoOps"), (Join-Path ${env:ProgramFiles} "NexoOps"), (Join-Path ${env:ProgramFiles} "Nexo Ops"))
  foreach ($path in @("HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*", "HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*")) {
    foreach ($item in @(Get-ItemProperty $path -ErrorAction SilentlyContinue)) {
      if ($item.DisplayName -match "Nexo\s*Ops" -and $item.InstallLocation) { $candidates += [string]$item.InstallLocation }
    }
  }
  $found = $candidates | Where-Object { $_ -and (Test-Path (Join-Path $_ "resources\deploy\docker-compose.desktop.yml")) } | Select-Object -Unique -First 1
  if (-not $found) { throw "Instalação Nexo Ops não encontrada." }
  return [IO.Path]::GetFullPath($found)
}
function Find-ProgramData {
  if ($ProgramDataDir) { return [IO.Path]::GetFullPath($ProgramDataDir) }
  foreach ($name in @("NexoOps", "Nexo Ops")) {
    $p = Join-Path ${env:ProgramData} $name
    if (Test-Path (Join-Path $p "config\.env")) { return [IO.Path]::GetFullPath($p) }
  }
  throw "Dados persistentes Nexo Ops não encontrados."
}
function Assert-Payload {
  $manifestPath = Join-Path $payload "contact-slot-names-fix-manifest.json"
  if (-not (Test-Path $manifestPath)) { throw "Manifesto do delta ausente." }
  $m = Get-Content $manifestPath -Raw | ConvertFrom-Json
  if ($m.version -ne $Version -or $m.baseOrchestrator -ne $BaseOrchestrator) { throw "Base incompatível; o delta foi recusado." }
  if ($m.includesDashboard -or $m.includesAppAsar -or $m.includesPostgres -or $m.includesRedis) { throw "Payload contém componente proibido." }
  $expected = @("orchestrator-context.zip")
  $actual = @($m.files.PSObject.Properties.Name)
  if ($actual.Count -ne 1 -or $actual[0] -ne $expected[0]) { throw "Payload incompleto." }
  foreach ($item in $m.files.PSObject.Properties) {
    $p = Join-Path $payload $item.Name
    if (-not (Test-Path $p -PathType Leaf)) { throw "Arquivo ausente: $($item.Name)" }
    if ((Hash $p) -ne [string]$item.Value.sha256) { throw "Hash inválido: $($item.Name)" }
  }
}
function OrchestratorImageLine([string[]]$Lines) {
  $inside = $false
  for ($i = 0; $i -lt $Lines.Count; $i++) {
    $line = [string]$Lines[$i]
    if ($line -match '^\s{2}orchestrator:\s*$') { $inside = $true; continue }
    if ($inside -and $line -match '^\s{2}\S') { $inside = $false }
    if ($inside -and $line -match '^\s{4}image:\s*(.+)$') { return [pscustomobject]@{ Index = $i; Value = $Matches[1].Trim() } }
  }
  throw "Serviço orchestrator não foi encontrado no compose."
}
function Assert-Installation([string]$DockerPath, [string]$EnvPath, [string]$ComposePath) {
  $envVersion = @(Get-Content -LiteralPath $EnvPath -ErrorAction Stop | Where-Object { $_ -match '^NEXOOPS_IMAGE_VERSION=' } | Select-Object -First 1)
  if (-not $envVersion -or $envVersion[0].Substring('NEXOOPS_IMAGE_VERSION='.Length) -ne '1.0.2-final') {
    throw "Instalação incompatível: NEXOOPS_IMAGE_VERSION não é 1.0.2-final."
  }
  $lines = [IO.File]::ReadAllLines($ComposePath)
  $line = OrchestratorImageLine $lines
  if ($line.Value -ne 'nexoops/orchestrator:${NEXOOPS_IMAGE_VERSION:-1.0.2}' -and $line.Value -ne $TargetOrchestrator) {
    throw "Compose incompatível: imagem do orchestrator não corresponde à base RC1."
  }
  $baseId = (Docker $DockerPath @("image", "inspect", $BaseOrchestrator, "--format", "{{.Id}}")).Trim()
  if (-not $baseId.StartsWith('sha256:', [StringComparison]::OrdinalIgnoreCase)) { throw "Imagem base do orchestrator não está disponível localmente." }
}
function Wait-Healthy([string]$DockerPath, [string]$EnvPath, [string]$ComposePath) {
  $deadline = (Get-Date).AddMinutes(4)
  do {
    $id = (Docker $DockerPath @("compose", "--project-name", "nexo-desktop", "--env-file", $EnvPath, "-f", $ComposePath, "ps", "-q", "orchestrator")).Trim()
    if ($id) {
      $state = (Docker $DockerPath @("inspect", "--format", "{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}", $id)).Trim()
      if ($state -eq 'healthy') { return }
    }
    Start-Sleep 5
  } while ((Get-Date) -lt $deadline)
  throw "Orchestrator não ficou saudável após a atualização."
}

$target = ''; $data = ''; $envPath = ''; $compose = ''; $backup = ''; $docker = $null; $mutated = $false
try {
  New-Item -ItemType Directory -Force -Path $stage | Out-Null
  Expand-Archive -LiteralPath $PayloadZip -DestinationPath $payload -Force
  Assert-Payload
  if ($SelfTest) { Log "SELFTEST PASS"; exit 0 }
  $target = Find-InstallDir; $data = Find-ProgramData; $envPath = Join-Path $data "config\.env"; $compose = Join-Path $target "resources\deploy\docker-compose.desktop.yml"
  $docker = Find-Docker
  if ((Docker $docker @("info", "--format", "{{.OSType}}" )).Trim() -ne 'linux') { throw "Docker Engine Linux não está pronto." }
  Assert-Installation $docker $envPath $compose
  $free = (Get-PSDrive -Name ([IO.Path]::GetPathRoot($data).Substring(0, 1))).Free
  $required = ((Get-Item $PayloadZip).Length * 3) + 512MB
  if ($free -lt $required) { throw "Espaço livre insuficiente no disco de dados." }
  $backup = Join-Path $data ("backups\contact-slot-names-fix-" + (Get-Date -Format "yyyyMMdd-HHmmss")); New-Item -ItemType Directory -Force -Path $backup | Out-Null
  Copy-Item $envPath (Join-Path $backup 'env') -Force; Copy-Item $compose (Join-Path $backup 'compose') -Force
  $running = Get-Process -Name NexoOps -ErrorAction SilentlyContinue; if ($running) { $running | Stop-Process -Force; Start-Sleep -Milliseconds 800 }
  $updateRoot = Join-Path $data "updates\Contact-Slot-Names-Fix"; $orch = Join-Path $updateRoot 'orchestrator'
  if (Test-Path $orch) { Remove-Item $orch -Recurse -Force }; New-Item -ItemType Directory -Force -Path $orch | Out-Null
  Expand-Archive (Join-Path $payload 'orchestrator-context.zip') $orch -Force
  Docker $docker @("build", "--progress=plain", "--pull=false", "--network", "none", "--tag", $TargetOrchestrator, "--build-arg", "BASE_IMAGE=$BaseOrchestrator", "--build-arg", "NEXO_BUILD_VERSION=$Version", "--file", (Join-Path $orch 'Dockerfile'), $orch) | Out-Null
  $lines = [IO.File]::ReadAllLines($compose); $image = OrchestratorImageLine $lines; $lines[$image.Index] = '    image: ' + $TargetOrchestrator; [IO.File]::WriteAllLines($compose, $lines, [Text.UTF8Encoding]::new($false)); $mutated = $true
  Docker $docker @("compose", "--project-name", "nexo-desktop", "--env-file", $envPath, "-f", $compose, "up", "-d", "--no-build", "--no-deps", "orchestrator") | Out-Null
  Wait-Healthy $docker $envPath $compose
  Log "UPDATE PASS target=$target backup=$backup"
  exit 0
} catch {
  Log ("UPDATE FAIL " + $_.Exception.Message)
  if ($mutated -and $backup -and $compose) {
    try {
      Copy-Item (Join-Path $backup 'env') $envPath -Force; Copy-Item (Join-Path $backup 'compose') $compose -Force
      if ($docker) { Docker $docker @("compose", "--project-name", "nexo-desktop", "--env-file", $envPath, "-f", $compose, "up", "-d", "--no-build", "--no-deps", "orchestrator") | Out-Null }
      Log 'ROLLBACK PASS'
    } catch { Log ("ROLLBACK FAIL " + $_.Exception.Message) }
  }
  exit 1
} finally {
  if (Test-Path $stage) { Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue }
}
