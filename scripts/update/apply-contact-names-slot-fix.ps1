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
$Version = "1.0.2-contact-names-slot-fix"
$BaseOrchestrator = "nexoops/orchestrator:1.0.2"
$stage = Join-Path ([IO.Path]::GetTempPath()) ("nexo-contact-names-slot-fix-" + [guid]::NewGuid().ToString("N"))
$payload = Join-Path $stage "payload"
$log = Join-Path ([IO.Path]::GetTempPath()) "nexoops-contact-names-slot-fix.log"
function Log([string]$Message) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f [DateTime]::UtcNow.ToString("o"), $Message) -Encoding UTF8 }
function Hash([string]$Path) { $a = [Security.Cryptography.SHA256]::Create(); $s = [IO.File]::OpenRead($Path); try { return ([BitConverter]::ToString($a.ComputeHash($s))).Replace('-', '').ToLowerInvariant() } finally { $s.Dispose(); $a.Dispose() } }
function Docker([string]$DockerPath, [string[]]$Arguments) {
  Log ("DOCKER " + ($Arguments -join " "))
  $psi = [Diagnostics.ProcessStartInfo]::new(); $psi.FileName = $DockerPath; $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true; $psi.Arguments = (($Arguments | ForEach-Object { '"' + ([string]$_).Replace('"', '\"') + '"' }) -join ' ')
  $p = [Diagnostics.Process]::new(); $p.StartInfo = $psi; if (-not $p.Start()) { throw "Não foi possível iniciar o Docker CLI." }; $out = $p.StandardOutput.ReadToEndAsync(); $err = $p.StandardError.ReadToEndAsync(); $p.WaitForExit(); $text = (($out.Result + [Environment]::NewLine + $err.Result).Trim()); $code = $p.ExitCode; $p.Dispose(); if ($code -ne 0) { throw $text }; return $text
}
function Find-Docker { $cmd = Get-Command docker.exe -CommandType Application -ErrorAction SilentlyContinue; if ($cmd) { return $cmd.Source }; foreach ($root in @($env:ProgramW6432, $env:ProgramFiles, [Environment]::GetEnvironmentVariable("ProgramFiles(x86)"))) { if ($root) { $p = Join-Path $root "Docker\Docker\resources\bin\docker.exe"; if (Test-Path $p -PathType Leaf) { return [IO.Path]::GetFullPath($p) } } }; throw "Docker não está disponível." }
function Find-InstallDir { $candidates = @($InstallDir, (Join-Path $env:ProgramW6432 "NexoOps"), (Join-Path $env:ProgramFiles "NexoOps"), (Join-Path $env:ProgramFiles "Nexo Ops")); $found = $candidates | Where-Object { $_ -and (Test-Path (Join-Path $_ "resources\deploy\docker-compose.desktop.yml")) } | Select-Object -Unique -First 1; if (-not $found) { throw "Instalação Nexo Ops não encontrada." }; return [IO.Path]::GetFullPath($found) }
function Find-ProgramData { if ($ProgramDataDir) { return [IO.Path]::GetFullPath($ProgramDataDir) }; foreach ($name in @("NexoOps", "Nexo Ops")) { $p = Join-Path $env:ProgramData $name; if (Test-Path (Join-Path $p "config\.env")) { return [IO.Path]::GetFullPath($p) } }; throw "Dados persistentes Nexo Ops não encontrados." }
function Assert-Payload {
  $manifestPath = Join-Path $payload "contact-names-slot-fix-manifest.json"; if (-not (Test-Path $manifestPath)) { throw "Manifesto ausente." }; $m = Get-Content $manifestPath -Raw | ConvertFrom-Json
  if ($m.version -ne $Version -or $m.baseOrchestrator -ne $BaseOrchestrator) { throw "Base incompatível; nenhum arquivo foi alterado." }
  if ($m.includesDashboard -or $m.includesPostgres -or $m.includesRedis -or $m.includesAppAsar -or -not $m.includesOrchestrator) { throw "Payload contém componente proibido." }
  $name = "orchestrator-context.zip"; $prop = $m.files.PSObject.Properties | Where-Object Name -eq $name; $file = Join-Path $payload $name; if (-not $prop -or -not (Test-Path $file -PathType Leaf)) { throw "Payload incompleto." }; if ((Hash $file) -ne [string]$prop.Value.sha256) { throw "Hash inválido." }
}
function Assert-Golden([string]$DockerPath, [string]$EnvPath, [string]$ComposePath) {
  $composeText = Get-Content $ComposePath -Raw
  if ($composeText -notmatch ('image:\s*' + [regex]::Escape($BaseOrchestrator))) { throw "A instalação não é a base 1.0.2 Golden; nenhum arquivo foi alterado." }
  $id = (Docker $DockerPath @("compose", "--project-name", "nexo-desktop", "--env-file", $EnvPath, "-f", $ComposePath, "ps", "-q", "orchestrator")).Trim()
  if ($id) { $actual = (Docker $DockerPath @("inspect", "--format", "{{.Config.Image}}", $id)).Trim(); if ($actual -ne $BaseOrchestrator) { throw "Orchestrator atual incompatível: $actual; nenhum arquivo foi alterado." } }
}
function Wait-Healthy([string]$DockerPath, [string]$EnvPath, [string]$ComposePath) { $deadline = (Get-Date).AddMinutes(4); do { try { $id = (Docker $DockerPath @("compose", "--project-name", "nexo-desktop", "--env-file", $EnvPath, "-f", $ComposePath, "ps", "-q", "orchestrator")).Trim(); if ($id) { $state = (Docker $DockerPath @("inspect", "--format", "{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}", $id)).Trim(); if ($state -eq "healthy") { return } } } catch { }; Start-Sleep 5 } while ((Get-Date) -lt $deadline); throw "Orchestrator não ficou saudável após o delta." }
$target = ""; $data = ""; $envPath = ""; $compose = ""; $backup = ""; $mutated = $false; $docker = $null
try {
  New-Item -ItemType Directory -Force -Path $stage | Out-Null; Expand-Archive -LiteralPath $PayloadZip -DestinationPath $payload -Force; Assert-Payload
  if ($SelfTest) { Log "SELFTEST PASS"; exit 0 }
  $target = Find-InstallDir; $data = Find-ProgramData; $envPath = Join-Path $data "config\.env"; $compose = Join-Path $target "resources\deploy\docker-compose.desktop.yml"; $docker = Find-Docker
  if ((Docker $docker @("info", "--format", "{{.OSType}}" )).Trim() -ne "linux") { throw "Docker Engine Linux não está pronto." }; Assert-Golden $docker $envPath $compose
  $drive = ([IO.Path]::GetPathRoot($data)).Substring(0, 1); $free = (Get-PSDrive -Name $drive).Free; $required = ((Get-Item $PayloadZip).Length * 3) + 512MB; if ($free -lt $required) { throw "Espaço livre insuficiente no disco de dados." }
  $backup = Join-Path $data ("backups\contact-names-slot-fix-" + (Get-Date -Format "yyyyMMdd-HHmmss")); New-Item -ItemType Directory -Force -Path $backup | Out-Null; Copy-Item $envPath (Join-Path $backup "env") -Force; Copy-Item $compose (Join-Path $backup "compose") -Force
  $running = Get-Process -Name NexoOps -ErrorAction SilentlyContinue; if ($running) { $running | Stop-Process -Force; Start-Sleep -Milliseconds 800 }; $mutated = $true
  $updateRoot = Join-Path $data "updates\Contact-Names-Slot-Fix"; $context = Join-Path $updateRoot "orchestrator"; if (Test-Path $context) { Remove-Item $context -Recurse -Force }; New-Item -ItemType Directory -Force -Path $context | Out-Null; Expand-Archive (Join-Path $payload "orchestrator-context.zip") $context -Force
  Docker $docker @("build", "--progress=plain", "--pull=false", "--network", "none", "--tag", "nexoops/orchestrator:$Version", "--build-arg", "BASE_IMAGE=$BaseOrchestrator", "--build-arg", "NEXO_BUILD_VERSION=$Version", "--file", (Join-Path $context "Dockerfile"), $context) | Out-Null
  $composeText = Get-Content $compose -Raw; $old = "image: $BaseOrchestrator"; $new = "image: nexoops/orchestrator:$Version"; if (([regex]::Matches($composeText, [regex]::Escape($old))).Count -ne 1) { throw "Linha da imagem base não encontrada." }; $composeText = $composeText.Replace($old, $new); [IO.File]::WriteAllText($compose, $composeText, [Text.UTF8Encoding]::new($false))
  Docker $docker @("compose", "--project-name", "nexo-desktop", "--env-file", $envPath, "-f", $compose, "up", "-d", "--no-build", "--no-deps", "orchestrator") | Out-Null; Wait-Healthy $docker $envPath $compose; Log "UPDATE PASS target=$target backup=$backup"; exit 0
}
catch {
  Log ("UPDATE FAIL " + $_.Exception.Message)
  if ($mutated -and $backup) { try { Copy-Item (Join-Path $backup "env") $envPath -Force; Copy-Item (Join-Path $backup "compose") $compose -Force; if ($docker) { Docker $docker @("compose", "--project-name", "nexo-desktop", "--env-file", $envPath, "-f", $compose, "up", "-d", "--no-build", "--no-deps", "orchestrator") | Out-Null }; Log "ROLLBACK PASS" } catch { Log ("ROLLBACK FAIL " + $_.Exception.Message) } }
  exit 1
}
finally { if (Test-Path $stage) { Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue } }
