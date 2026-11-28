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

$Version = "1.0.2-conversations-stability-fix"
$BaseDashboard = "nexoops/dashboard:1.0.2-final"
$BaseOrchestrator = "nexoops/orchestrator:1.0.2-final-contact-account-isolation"
$stage = Join-Path ([IO.Path]::GetTempPath()) ("nexo-conversations-stability-fix-" + [guid]::NewGuid().ToString("N"))
$payload = Join-Path $stage "payload"
$log = Join-Path ([IO.Path]::GetTempPath()) "nexoops-conversations-stability-fix.log"

function Log([string]$Message) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f [DateTime]::UtcNow.ToString("o"), $Message) -Encoding UTF8 }
function Hash([string]$Path) { $a = [Security.Cryptography.SHA256]::Create(); $s = [IO.File]::OpenRead($Path); try { return ([BitConverter]::ToString($a.ComputeHash($s))).Replace('-', '').ToLowerInvariant() } finally { $s.Dispose(); $a.Dispose() } }
function Docker([string]$DockerPath, [string[]]$Arguments) {
  Log ("DOCKER " + ($Arguments -join " "))
  $psi = [Diagnostics.ProcessStartInfo]::new(); $psi.FileName = $DockerPath; $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
  $psi.Arguments = (($Arguments | ForEach-Object { '"' + ([string]$_).Replace('"', '\"') + '"' }) -join ' ')
  $p = [Diagnostics.Process]::new(); $p.StartInfo = $psi; if (-not $p.Start()) { throw "Não foi possível iniciar o Docker CLI." }
  $out = $p.StandardOutput.ReadToEndAsync(); $err = $p.StandardError.ReadToEndAsync(); $p.WaitForExit(); $text = (($out.Result + [Environment]::NewLine + $err.Result).Trim()); $code = $p.ExitCode; $p.Dispose()
  if ($code -ne 0) { throw $text }; return $text
}
function Find-Docker {
  $cmd = Get-Command docker.exe -CommandType Application -ErrorAction SilentlyContinue; if ($cmd) { return $cmd.Source }
  foreach ($root in @($env:ProgramW6432, $env:ProgramFiles, [Environment]::GetEnvironmentVariable("ProgramFiles(x86)"))) { if ($root) { $p = Join-Path $root "Docker\Docker\resources\bin\docker.exe"; if (Test-Path $p -PathType Leaf) { return [IO.Path]::GetFullPath($p) } } }
  throw "Docker não está disponível."
}
function Find-InstallDir {
  $candidates = @($InstallDir, (Join-Path $env:ProgramW6432 "NexoOps"), (Join-Path $env:ProgramFiles "NexoOps"), (Join-Path $env:ProgramFiles "Nexo Ops"))
  $found = $candidates | Where-Object { $_ -and (Test-Path (Join-Path $_ "resources\deploy\docker-compose.desktop.yml")) } | Select-Object -Unique -First 1
  if (-not $found) { throw "Instalação Nexo Ops não encontrada." }; return [IO.Path]::GetFullPath($found)
}
function Find-ProgramData {
  if ($ProgramDataDir) { return [IO.Path]::GetFullPath($ProgramDataDir) }
  foreach ($name in @("NexoOps", "Nexo Ops")) { $p = Join-Path $env:ProgramData $name; if (Test-Path (Join-Path $p "config\.env")) { return [IO.Path]::GetFullPath($p) } }
  throw "Dados persistentes Nexo Ops não encontrados."
}
function Assert-Payload {
  $manifestPath = Join-Path $payload "conversations-stability-fix-manifest.json"; if (-not (Test-Path $manifestPath)) { throw "Manifesto do delta ausente." }
  $m = Get-Content $manifestPath -Raw | ConvertFrom-Json
  if ($m.version -ne $Version -or $m.baseDashboard -ne $BaseDashboard -or $m.baseOrchestrator -ne $BaseOrchestrator) { throw "Base incompatível; o delta foi recusado." }
  if ($m.includesPostgres -or $m.includesRedis -or $m.includesAppAsar -or -not $m.includesDashboard -or -not $m.includesOrchestrator) { throw "Payload contém componentes incompatíveis." }
  $expected = @("orchestrator-context.zip", "dashboard-context.zip"); $actual = @($m.files.PSObject.Properties.Name)
  if ($actual.Count -ne $expected.Count -or @($expected | Where-Object { $actual -notcontains $_ }).Count -gt 0) { throw "Payload incompleto." }
  foreach ($property in $m.files.PSObject.Properties) { $p = Join-Path $payload $property.Name; if (-not (Test-Path $p -PathType Leaf)) { throw "Arquivo ausente: $($property.Name)" }; if ((Hash $p) -ne [string]$property.Value.sha256) { throw "Hash inválido: $($property.Name)" } }
}
function Assert-GoldenRuntime([string]$DockerPath, [string]$EnvPath, [string]$ComposePath) {
  $text = Get-Content $ComposePath -Raw
  if ($text -notmatch ('image:\s*' + [regex]::Escape($BaseOrchestrator))) { throw "Orchestrator base incompatível; nenhum arquivo foi alterado." }
  # A instalação Golden usa o tag resolvido por variável no compose; a imagem
  # efetivamente executada continua sendo validada abaixo pelo Config.Image.
  $dashboardPlaceholder = 'image:\s*nexoops/dashboard:\$\{NEXOOPS_IMAGE_VERSION:-1\.0\.2\}'
  if ($text -notmatch ('image:\s*' + [regex]::Escape($BaseDashboard)) -and $text -notmatch $dashboardPlaceholder) { throw "Dashboard base incompatível; nenhum arquivo foi alterado." }
  $orchestrator = (Docker $DockerPath @("compose", "--project-name", "nexo-desktop", "--env-file", $EnvPath, "-f", $ComposePath, "ps", "-q", "orchestrator")).Trim()
  if ($orchestrator) { $actual = (Docker $DockerPath @("inspect", "--format", "{{.Config.Image}}", $orchestrator)).Trim(); if ($actual -ne $BaseOrchestrator) { throw "Orchestrator atual incompatível: $actual" } }
  $dashboard = (Docker $DockerPath @("compose", "--project-name", "nexo-desktop", "--env-file", $EnvPath, "-f", $ComposePath, "ps", "-q", "dashboard")).Trim()
  if ($dashboard) { $actual = (Docker $DockerPath @("inspect", "--format", "{{.Config.Image}}", $dashboard)).Trim(); if ($actual -ne $BaseDashboard) { throw "Dashboard atual incompatível: $actual" } }
}
function Wait-Healthy([string]$DockerPath, [string]$EnvPath, [string]$ComposePath) {
  $deadline = (Get-Date).AddMinutes(5)
  do {
    $ok = $true
    foreach ($service in @("postgres", "redis", "orchestrator", "dashboard")) {
      try { $id = (Docker $DockerPath @("compose", "--project-name", "nexo-desktop", "--env-file", $EnvPath, "-f", $ComposePath, "ps", "-q", $service)).Trim(); if (-not $id) { $ok = $false; continue }; $status = (Docker $DockerPath @("inspect", "--format", "{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}", $id)).Trim(); if ($status -ne "healthy") { $ok = $false } } catch { $ok = $false }
    }
    if ($ok) { return }; Start-Sleep 5
  } while ((Get-Date) -lt $deadline)
  throw "Os serviços não ficaram saudáveis após o delta."
}

$target = ""; $data = ""; $envPath = ""; $compose = ""; $backup = ""; $mutated = $false; $docker = $null
try {
  New-Item -ItemType Directory -Force -Path $stage | Out-Null; Expand-Archive -LiteralPath $PayloadZip -DestinationPath $payload -Force; Assert-Payload
  if ($SelfTest) { Log "SELFTEST PASS"; exit 0 }
  $target = Find-InstallDir; $data = Find-ProgramData; $envPath = Join-Path $data "config\.env"; $compose = Join-Path $target "resources\deploy\docker-compose.desktop.yml"
  $docker = Find-Docker; if ((Docker $docker @("info", "--format", "{{.OSType}}" )).Trim() -ne "linux") { throw "Docker Engine Linux não está pronto." }; Assert-GoldenRuntime $docker $envPath $compose
  $drive = ([IO.Path]::GetPathRoot($data)).Substring(0, 1); $free = (Get-PSDrive -Name $drive).Free; $required = ((Get-Item $PayloadZip).Length * 3) + 768MB; if ($free -lt $required) { throw "Espaço livre insuficiente no disco de dados." }
  $backup = Join-Path $data ("backups\conversations-stability-fix-" + (Get-Date -Format "yyyyMMdd-HHmmss")); New-Item -ItemType Directory -Force -Path $backup | Out-Null; Copy-Item $envPath (Join-Path $backup "env") -Force; Copy-Item $compose (Join-Path $backup "compose") -Force
  $running = Get-Process -Name NexoOps -ErrorAction SilentlyContinue; if ($running) { $running | Stop-Process -Force; Start-Sleep -Milliseconds 800 }; $mutated = $true
  $updateRoot = Join-Path $data "updates\Conversations-Stability-Fix"; $orch = Join-Path $updateRoot "orchestrator"; $dash = Join-Path $updateRoot "dashboard"; foreach ($dir in @($orch, $dash)) { if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }; New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  Expand-Archive (Join-Path $payload "orchestrator-context.zip") $orch -Force; Expand-Archive (Join-Path $payload "dashboard-context.zip") $dash -Force
  Docker $docker @("build", "--progress=plain", "--pull=false", "--network", "none", "--tag", "nexoops/orchestrator:$Version", "--build-arg", "BASE_IMAGE=$BaseOrchestrator", "--build-arg", "NEXO_BUILD_VERSION=$Version", "--file", (Join-Path $orch "Dockerfile"), $orch) | Out-Null
  Docker $docker @("build", "--progress=plain", "--pull=false", "--network", "none", "--tag", "nexoops/dashboard:$Version", "--build-arg", "BASE_IMAGE=$BaseDashboard", "--build-arg", "NEXO_BUILD_VERSION=$Version", "--file", (Join-Path $dash "Dockerfile"), $dash) | Out-Null
  $composeText = Get-Content $compose -Raw; $composeText = $composeText.Replace("image: $BaseOrchestrator", "image: nexoops/orchestrator:$Version").Replace("image: nexoops/dashboard:`${NEXOOPS_IMAGE_VERSION:-1.0.2}", "image: nexoops/dashboard:$Version"); if ($composeText -notmatch [regex]::Escape("image: nexoops/orchestrator:$Version") -or $composeText -notmatch [regex]::Escape("image: nexoops/dashboard:$Version")) { throw "Compose não pôde ser atualizado." }; [IO.File]::WriteAllText($compose, $composeText, [Text.UTF8Encoding]::new($false))
  $lines = @(Get-Content $envPath) | Where-Object { $_ -notmatch '^NEXOOPS_IMAGE_VERSION=' }; $lines += "NEXOOPS_IMAGE_VERSION=$Version"; [IO.File]::WriteAllLines($envPath, $lines, [Text.UTF8Encoding]::new($false))
  Docker $docker @("compose", "--project-name", "nexo-desktop", "--env-file", $envPath, "-f", $compose, "up", "-d", "--no-build", "--no-deps", "orchestrator", "dashboard") | Out-Null; Wait-Healthy $docker $envPath $compose; Log "UPDATE PASS target=$target backup=$backup"; exit 0
}
catch {
  Log ("UPDATE FAIL " + $_.Exception.Message)
  if ($mutated -and $backup) { try { Copy-Item (Join-Path $backup "env") $envPath -Force; Copy-Item (Join-Path $backup "compose") $compose -Force; if ($docker) { Docker $docker @("compose", "--project-name", "nexo-desktop", "--env-file", $envPath, "-f", $compose, "up", "-d", "--no-build", "--no-deps", "orchestrator", "dashboard") | Out-Null }; Log "ROLLBACK PASS" } catch { Log ("ROLLBACK FAIL " + $_.Exception.Message) }
  }
  exit 1
}
finally { if (Test-Path $stage) { Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue } }
