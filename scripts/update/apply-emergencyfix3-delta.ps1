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
$Version = "1.0.2-emergencyfix3"
$stage = Join-Path ([System.IO.Path]::GetTempPath()) ("nexo-emergencyfix3-" + [guid]::NewGuid().ToString("N"))
$payload = Join-Path $stage "payload"
$log = Join-Path ([System.IO.Path]::GetTempPath()) "nexoops-emergencyfix3.log"

function Log([string]$Message) {
  Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f [DateTime]::UtcNow.ToString("o"), $Message) -Encoding UTF8
}
function Hash([string]$Path) {
  $algorithm = [Security.Cryptography.SHA256]::Create()
  $stream = [IO.File]::OpenRead($Path)
  try { return ([BitConverter]::ToString($algorithm.ComputeHash($stream))).Replace('-', '').ToLowerInvariant() }
  finally { $stream.Dispose(); $algorithm.Dispose() }
}
function Assert-Payload {
  $manifestPath = Join-Path $payload "emergencyfix3-manifest.json"
  if (-not (Test-Path $manifestPath)) { throw "Manifesto EmergencyFix3 ausente." }
  $manifest = Get-Content $manifestPath -Raw | ConvertFrom-Json
  if ($manifest.version -ne $Version -or $manifest.baseVersion -ne "1.0.2-hotfix1-delta") { throw "Versão/base do EmergencyFix3 inválida." }
  $expected = @("app.asar", "orchestrator-context.zip", "dashboard-context.zip")
  $actual = @($manifest.files.PSObject.Properties.Name)
  if ($actual.Count -ne 3 -or @($expected | Where-Object { $actual -notcontains $_ }).Count -gt 0) { throw "Payload EmergencyFix3 incompleto." }
  foreach ($property in $manifest.files.PSObject.Properties) {
    $file = Join-Path $payload $property.Name
    if (-not (Test-Path $file -PathType Leaf)) { throw "Arquivo do patch ausente: $($property.Name)" }
    if ((Hash $file) -ne [string]$property.Value.sha256.ToLowerInvariant()) { throw "Hash inválido: $($property.Name)" }
  }
}
function Get-RegistryInstallDirs {
  foreach ($path in @("HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*", "HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*", "HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*")) {
    foreach ($entry in @(Get-ItemProperty -Path $path -ErrorAction SilentlyContinue)) {
      if ($entry.DisplayName -and $entry.DisplayName -match "Nexo\s*Ops") {
        if ($entry.InstallLocation) { $entry.InstallLocation }
        elseif ($entry.DisplayIcon) {
          $icon = ([string]$entry.DisplayIcon -replace ',\d+$', '').Trim('"')
          if (Test-Path $icon -PathType Leaf) { Split-Path $icon -Parent }
        }
      }
    }
  }
}
function Get-ProcessInstallDirs {
  foreach ($process in @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match '^NexoOps$' })) {
    try { if ($process.Path) { Split-Path $process.Path -Parent } } catch { Log ("PROCESS_DISCOVERY_SKIP pid=$($process.Id) error=" + $_.Exception.Message) }
  }
}
function Get-ShortcutInstallDirs {
  $paths = @(
    (Join-Path ${env:PUBLIC} "Desktop\Nexo Ops.lnk"),
    (Join-Path ${env:ProgramData} "Microsoft\Windows\Start Menu\Programs\Nexo Ops\Nexo Ops.lnk"),
    (Join-Path ${env:APPDATA} "Microsoft\Windows\Start Menu\Programs\Nexo Ops.lnk")
  ) | Where-Object { $_ -and (Test-Path $_ -PathType Leaf) }
  foreach ($path in $paths) {
    try {
      $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($path)
      if ($shortcut.TargetPath -and (Test-Path $shortcut.TargetPath -PathType Leaf)) { Split-Path $shortcut.TargetPath -Parent }
    } catch { Log ("SHORTCUT_DISCOVERY_SKIP path=$path error=" + $_.Exception.Message) }
  }
}
function Find-InstallDir {
  $roots = @(${env:ProgramW6432}, ${env:ProgramFiles}, ${env:ProgramFiles(x86)}, [Environment]::GetFolderPath([Environment+SpecialFolder]::ProgramFiles)) | Where-Object { $_ } | Select-Object -Unique
  $candidates = @($InstallDir, (Join-Path ${env:ProgramW6432} "NexoOps"), (Join-Path ${env:ProgramFiles} "NexoOps"))
  $candidates += @(Get-RegistryInstallDirs)
  $candidates += @(Get-ProcessInstallDirs)
  $candidates += @(Get-ShortcutInstallDirs)
  foreach ($root in $roots) { $candidates += Join-Path $root "NexoOps"; $candidates += Join-Path $root "Nexo Ops" }
  $found = $candidates | Where-Object { $_ -and (Test-Path (Join-Path $_ "resources")) -and (Test-Path (Join-Path $_ "resources\deploy\docker-compose.desktop.yml")) } | Select-Object -Unique | Select-Object -First 1
  if (-not $found) { throw "A instalação Nexo Ops não foi encontrada." }
  Log "INSTALL_DISCOVERED target=$found"
  [System.IO.Path]::GetFullPath($found)
}
function Find-ProgramData {
  if ($ProgramDataDir) { return [System.IO.Path]::GetFullPath($ProgramDataDir) }
  $candidates = @("NexoOps", "Nexo Ops") | ForEach-Object { Join-Path ${env:ProgramData} $_ }
  $found = $candidates | Where-Object { Test-Path (Join-Path $_ "config\.env") } | Select-Object -First 1
  if (-not $found) { throw "Dados persistentes Nexo Ops não foram encontrados." }
  [System.IO.Path]::GetFullPath($found)
}
function Find-Docker {
  # The script exposes a Docker helper function below. Resolve only the
  # native executable so Get-Command cannot accidentally return that helper.
  $command = Get-Command docker.exe -CommandType Application -ErrorAction SilentlyContinue
  if ($command) { return $command.Source }
  foreach ($root in @(${env:ProgramW6432}, ${env:ProgramFiles}, ${env:ProgramFiles(x86)})) {
    if ($root) {
      $candidate = Join-Path $root "Docker\Docker\resources\bin\docker.exe"
      if (Test-Path $candidate -PathType Leaf) { return [System.IO.Path]::GetFullPath($candidate) }
    }
  }
  throw "Docker não está disponível para aplicar o EmergencyFix3."
}
function Docker([string]$DockerPath, [string[]]$Arguments) {
  Log ("DOCKER_CMD " + $DockerPath + " " + ($Arguments -join " "))
  $startInfo = New-Object System.Diagnostics.ProcessStartInfo
  $startInfo.FileName = $DockerPath
  $startInfo.UseShellExecute = $false
  $startInfo.CreateNoWindow = $true
  $startInfo.RedirectStandardOutput = $true
  $startInfo.RedirectStandardError = $true
  $startInfo.Arguments = (($Arguments | ForEach-Object { '"' + ([string]$_).Replace('"', '\"') + '"' }) -join ' ')
  $process = New-Object System.Diagnostics.Process
  $process.StartInfo = $startInfo
  if (-not $process.Start()) { throw "Não foi possível iniciar o Docker CLI." }
  $stdoutTask = $process.StandardOutput.ReadToEndAsync()
  $stderrTask = $process.StandardError.ReadToEndAsync()
  $process.WaitForExit()
  $output = (($stdoutTask.Result + [Environment]::NewLine + $stderrTask.Result).Trim())
  $exitCode = $process.ExitCode
  $process.Dispose()
  $logOutput = if ($output.Length -gt 4000) { $output.Substring(0, 4000) + " …" } else { $output }
  if ($exitCode -ne 0) {
    Log ("DOCKER_FAIL exit=$exitCode output=" + $logOutput)
    throw $output
  }
  Log ("DOCKER_OK exit=$exitCode output=" + $logOutput)
  $output
}
function Ensure-DockerReady([string]$DockerPath) {
  try {
    $ostype = (Docker $DockerPath @("info", "--format", "{{.OSType}}")).Trim()
    if ($ostype -ne "linux") { throw "O Docker Desktop está no modo '$ostype'; o Nexo requer o engine Linux." }
    return
  } catch {
    Log ("DOCKER_NOT_READY " + $_.Exception.Message)
  }
  $desktopCandidates = @(
    (Join-Path ${env:ProgramW6432} "Docker\Docker\Docker Desktop.exe"),
    (Join-Path ${env:ProgramFiles} "Docker\Docker\Docker Desktop.exe"),
    (Join-Path ${env:ProgramFiles(x86)} "Docker\Docker\Docker Desktop.exe"),
    (Join-Path ${env:LOCALAPPDATA} "Docker\Docker Desktop.exe")
  ) | Where-Object { $_ -and (Test-Path $_ -PathType Leaf) } | Select-Object -Unique
  $desktop = $desktopCandidates | Select-Object -First 1
  if (-not $desktop) { throw "Docker Desktop não está instalado ou não foi encontrado." }
  $desktopProcess = Get-Process -Name "Docker Desktop" -ErrorAction SilentlyContinue
  if (-not $desktopProcess) {
    Log ("DOCKER_START path=$desktop")
    Start-Process -FilePath $desktop -WorkingDirectory (Split-Path $desktop -Parent) | Out-Null
  }
  $deadline = (Get-Date).AddMinutes(3)
  do {
    Start-Sleep -Seconds 4
    try {
      $ostype = (Docker $DockerPath @("info", "--format", "{{.OSType}}")).Trim()
      if ($ostype -eq "linux") { Log "DOCKER_READY"; return }
      if ($ostype) { throw "O Docker Desktop está no modo '$ostype'; o Nexo requer o engine Linux." }
    } catch { }
  } while ((Get-Date) -lt $deadline)
  throw "Docker Desktop não ficou pronto em até 3 minutos. Abra o Docker Desktop e tente novamente."
}
function BaseImage([string]$DockerPath, [string]$Name) {
  foreach ($tag in @("$Name`:1.0.2-hotfix1-delta", "$Name`:1.0.2", "$Name`:1.0.2-emergencyfix3")) {
    try { Docker $DockerPath @("image", "inspect", $tag) | Out-Null; return $tag } catch { }
  }
  throw "Imagem base não encontrada localmente: $Name"
}
function Wait-Healthy([string]$DockerPath, [string]$EnvPath, [string]$ComposePath) {
  $deadline = (Get-Date).AddMinutes(4)
  do {
    $allHealthy = $true
    foreach ($service in @("postgres", "redis", "orchestrator", "dashboard")) {
      try {
        $id = (Docker $DockerPath @("compose", "--project-name", "nexo-desktop", "--env-file", $EnvPath, "-f", $ComposePath, "ps", "-q", $service)).Trim()
        if (-not $id) { $allHealthy = $false; continue }
        $status = (Docker $DockerPath @("inspect", "--format", "{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}", $id)).Trim()
        if ($status -ne "healthy") { $allHealthy = $false }
      } catch { $allHealthy = $false }
    }
    if ($allHealthy) { return }
    Start-Sleep -Seconds 5
  } while ((Get-Date) -lt $deadline)
  throw "Os serviços não ficaram healthy após o update."
}

$target = ""; $data = ""; $backup = ""; $asarTarget = ""; $envPath = ""; $compose = ""; $mutated = $false
try {
  New-Item -ItemType Directory -Force -Path $stage | Out-Null
  Expand-Archive -LiteralPath $PayloadZip -DestinationPath $payload -Force
  Assert-Payload
  if ($SelfTest) { Log "SELFTEST PASS"; exit 0 }
  $target = Find-InstallDir
  $data = Find-ProgramData
  $compose = Join-Path $target "resources\deploy\docker-compose.desktop.yml"
  $envPath = Join-Path $data "config\.env"
  if (-not (Test-Path $envPath)) { throw "Configuração persistente não encontrada: $envPath" }
  $drive = ([IO.Path]::GetPathRoot($data)).Substring(0, 1)
  $free = (Get-PSDrive -Name $drive).Free
  $required = ((Get-Item $PayloadZip).Length * 3) + 2GB
  if ($free -lt $required) { throw ("Espaço livre insuficiente no disco de dados: " + [math]::Round($free / 1GB, 2) + " GB.") }
  $backup = Join-Path $data ("backups\emergencyfix3-" + (Get-Date -Format "yyyyMMdd-HHmmss"))
  New-Item -ItemType Directory -Force -Path $backup | Out-Null
  $asarTarget = Join-Path $target "resources\app.asar"
  if (Test-Path $asarTarget) { Copy-Item $asarTarget (Join-Path $backup "app.asar") -Force }
  Copy-Item $envPath (Join-Path $backup "env") -Force
  Copy-Item $compose (Join-Path $backup "docker-compose.desktop.yml") -Force
  $running = Get-Process -Name "NexoOps" -ErrorAction SilentlyContinue
  if ($running) { $running | Stop-Process -Force; Start-Sleep -Milliseconds 800 }
  $mutated = $true
  Copy-Item (Join-Path $payload "app.asar") $asarTarget -Force
  $updateRoot = Join-Path $data "updates\EmergencyFix3"
  New-Item -ItemType Directory -Force -Path $updateRoot | Out-Null
  $orchContext = Join-Path $updateRoot "orchestrator"
  $dashContext = Join-Path $updateRoot "dashboard"
  foreach ($dir in @($orchContext, $dashContext)) { if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }; New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  Expand-Archive (Join-Path $payload "orchestrator-context.zip") $orchContext -Force
  Expand-Archive (Join-Path $payload "dashboard-context.zip") $dashContext -Force
  $docker = Find-Docker
  Ensure-DockerReady $docker
  $orchBase = BaseImage $docker "nexoops/orchestrator"
  $dashBase = BaseImage $docker "nexoops/dashboard"
  Docker $docker @("build", "--progress=plain", "--pull=false", "--network", "none", "--tag", "nexoops/orchestrator:$Version", "--build-arg", "BASE_IMAGE=$orchBase", "--build-arg", "NEXO_BUILD_VERSION=$Version", "--file", (Join-Path $orchContext "Dockerfile"), $orchContext) | Out-Null
  Docker $docker @("build", "--progress=plain", "--pull=false", "--network", "none", "--tag", "nexoops/dashboard:$Version", "--build-arg", "BASE_IMAGE=$dashBase", "--build-arg", "NEXO_BUILD_VERSION=$Version", "--file", (Join-Path $dashContext "Dockerfile"), $dashContext) | Out-Null
  $lines = @(Get-Content $envPath) | Where-Object { $_ -notmatch '^NEXOOPS_IMAGE_VERSION=' }
  $lines += "NEXOOPS_IMAGE_VERSION=$Version"
  [IO.File]::WriteAllLines($envPath, $lines, [Text.UTF8Encoding]::new($false))
  Docker $docker @("compose", "--project-name", "nexo-desktop", "--env-file", $envPath, "-f", $compose, "up", "-d", "--no-build", "--no-deps", "orchestrator", "dashboard") | Out-Null
  Wait-Healthy $docker $envPath $compose
  # The desktop bootstrap marker can already exist when this patch is applied
  # over an earlier EmergencyFix3 build. Deploy explicitly so additive inbox
  # action migrations are never skipped by a stale marker.
  Docker $docker @("compose", "--project-name", "nexo-desktop", "--env-file", $envPath, "-f", $compose, "exec", "-T", "orchestrator", "npx", "prisma", "migrate", "deploy") | Out-Null
  Log "UPDATE PASS target=$target version=$Version backup=$backup"
  exit 0
} catch {
  Log ("UPDATE FAIL " + $_.Exception.Message)
  if (-not $SelfTest -and $mutated) {
    try {
      if ($backup -and (Test-Path (Join-Path $backup "app.asar"))) { Copy-Item (Join-Path $backup "app.asar") $asarTarget -Force }
      if ($backup -and (Test-Path (Join-Path $backup "env"))) { Copy-Item (Join-Path $backup "env") $envPath -Force }
      if ($backup -and (Test-Path (Join-Path $backup "docker-compose.desktop.yml"))) { Copy-Item (Join-Path $backup "docker-compose.desktop.yml") $compose -Force }
      Log "ROLLBACK PASS backup=$backup"
    } catch { Log ("ROLLBACK FAIL " + $_.Exception.Message) }
  }
  exit 1
} finally {
  if (Test-Path $stage) { Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue }
}
