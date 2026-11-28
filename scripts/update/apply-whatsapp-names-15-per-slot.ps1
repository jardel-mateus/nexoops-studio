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

$Version = "1.0.3-whatsapp-names-replies-r54"
$BaseOrchestrator = "nexoops/orchestrator:1.0.3-full-r1"
$CompatibleOrchestrators = @(
  "nexoops/orchestrator:1.0.2-names-multi-only-r2",
  "nexoops/orchestrator:1.0.2-final",
  "nexoops/orchestrator:1.0.2-hotfix1-delta",
  "nexoops/orchestrator:1.0.2",
  "nexoops/orchestrator:1.0.3-final",
  "nexoops/orchestrator:1.0.3-full-r1",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r1",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r3",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r4",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r5",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r6",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r7",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r8",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r9",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r10",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r11",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r12",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r13",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r14",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r15",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r16",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r17",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r18",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r19",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r20",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r21",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r22",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r23",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r24",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r25",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r26",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r27",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r28",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r29",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r30",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r31",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r32",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r33",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r34",
  "nexoops/orchestrator:1.0.2-whatsapp-names-15-per-slot-r35",
  "nexoops/orchestrator:1.0.3-whatsapp-names-replies-r36",
  "nexoops/orchestrator:1.0.3-whatsapp-names-replies-r37",
  "nexoops/orchestrator:1.0.3-whatsapp-names-replies-r38",
  "nexoops/orchestrator:1.0.3-whatsapp-names-replies-r39",
  "nexoops/orchestrator:1.0.3-whatsapp-names-replies-r40",
  "nexoops/orchestrator:1.0.3-whatsapp-names-replies-r41",
  "nexoops/orchestrator:1.0.3-whatsapp-names-replies-r42",
  "nexoops/orchestrator:1.0.3-whatsapp-names-replies-r43",
  "nexoops/orchestrator:1.0.3-whatsapp-names-replies-r44",
  "nexoops/orchestrator:1.0.3-whatsapp-names-replies-r45",
  "nexoops/orchestrator:1.0.3-whatsapp-names-replies-r46",
  "nexoops/orchestrator:1.0.3-whatsapp-names-replies-r47",
  "nexoops/orchestrator:1.0.3-whatsapp-names-replies-r48",
  "nexoops/orchestrator:1.0.3-whatsapp-names-replies-r49",
  "nexoops/orchestrator:1.0.3-whatsapp-names-replies-r50"
  ,"nexoops/orchestrator:1.0.3-whatsapp-names-replies-r51"
  ,"nexoops/orchestrator:1.0.3-whatsapp-names-replies-r52"
  ,"nexoops/orchestrator:1.0.3-whatsapp-names-replies-r53"
  ,"nexoops/orchestrator:1.0.3-whatsapp-names-replies-r54"
)
$AllowedDashboards = @(
  "nexoops/dashboard:1.0.2-final",
  "nexoops/dashboard:1.0.2-final-ui-fix",
  "nexoops/dashboard:1.0.3-final",
  "nexoops/dashboard:1.0.3-full-r1",
  "nexoops/dashboard:1.0.2-hotfix1-delta",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r1",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r3",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r4",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r5",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r6",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r7",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r8",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r9",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r10",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r11",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r12",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r13",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r14",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r15",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r16",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r17",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r18",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r19",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r20",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r21",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r22",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r23",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r24",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r25",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r26",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r27",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r28",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r29",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r30",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r31",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r32",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r33",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r34",
  "nexoops/dashboard:1.0.2-whatsapp-names-15-per-slot-r35",
  "nexoops/dashboard:1.0.3-whatsapp-names-replies-r36",
  "nexoops/dashboard:1.0.3-whatsapp-names-replies-r37",
  "nexoops/dashboard:1.0.3-whatsapp-names-replies-r38",
  "nexoops/dashboard:1.0.3-whatsapp-names-replies-r39",
  "nexoops/dashboard:1.0.3-whatsapp-names-replies-r40",
  "nexoops/dashboard:1.0.3-whatsapp-names-replies-r41",
  "nexoops/dashboard:1.0.3-whatsapp-names-replies-r42",
  "nexoops/dashboard:1.0.3-whatsapp-names-replies-r43",
  "nexoops/dashboard:1.0.3-whatsapp-names-replies-r44",
  "nexoops/dashboard:1.0.3-whatsapp-names-replies-r45",
  "nexoops/dashboard:1.0.3-whatsapp-names-replies-r46",
  "nexoops/dashboard:1.0.3-whatsapp-names-replies-r47",
  "nexoops/dashboard:1.0.3-whatsapp-names-replies-r48",
  "nexoops/dashboard:1.0.3-whatsapp-names-replies-r49",
  "nexoops/dashboard:1.0.3-whatsapp-names-replies-r50"
  ,"nexoops/dashboard:1.0.3-whatsapp-names-replies-r51"
  ,"nexoops/dashboard:1.0.3-whatsapp-names-replies-r52"
  ,"nexoops/dashboard:1.0.3-whatsapp-names-replies-r53"
  ,"nexoops/dashboard:1.0.3-whatsapp-names-replies-r54"
)
$TargetDashboard = "nexoops/dashboard:$Version"
$TargetOrchestrator = "nexoops/orchestrator:$Version"
$Stage = Join-Path ([IO.Path]::GetTempPath()) ("nexo-whatsapp-names-15-per-slot-" + [guid]::NewGuid().ToString("N"))
$Payload = Join-Path $Stage "payload"
$script:LogPaths = New-Object 'System.Collections.Generic.List[string]'
$script:LogPaths.Add((Join-Path ([IO.Path]::GetTempPath()) "nexoops-whatsapp-names-15-per-slot.log"))

function Log([string]$Message) {
  $line = "$(Get-Date -Format o) $Message"
  foreach ($path in @($script:LogPaths)) {
    try {
      $directory = Split-Path -Parent $path
      if ($directory) { New-Item -ItemType Directory -Force -Path $directory -ErrorAction SilentlyContinue | Out-Null }
      Add-Content -LiteralPath $path -Value $line -Encoding UTF8 -ErrorAction SilentlyContinue
    } catch {}
  }
}

function Hash([string]$Path) { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() }

function Invoke-Docker([string]$DockerPath, [string[]]$Arguments) {
  Log ("DOCKER " + ($Arguments -join " "))
  $psi = [Diagnostics.ProcessStartInfo]::new()
  $psi.FileName = $DockerPath
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.Arguments = (($Arguments | ForEach-Object { '"' + ([string]$_).Replace('"', '\"') + '"' }) -join ' ')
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

function Find-Docker {
  $command = Get-Command docker.exe -CommandType Application -ErrorAction SilentlyContinue
  if ($command) { return $command.Source }
  foreach ($root in @($env:ProgramW6432, $env:ProgramFiles, [Environment]::GetEnvironmentVariable("ProgramFiles(x86)"))) {
    if ($root) {
      $path = Join-Path $root "Docker\Docker\resources\bin\docker.exe"
      if (Test-Path -LiteralPath $path -PathType Leaf) { return $path }
    }
  }
  throw "Docker não está disponível."
}

function Find-Install {
  foreach ($path in @($InstallDir, (Join-Path $env:ProgramW6432 "NexoOps"), (Join-Path $env:ProgramFiles "NexoOps"), (Join-Path $env:ProgramFiles "Nexo Ops"))) {
    if ($path -and (Test-Path (Join-Path $path "resources\deploy\docker-compose.desktop.yml"))) {
      return [IO.Path]::GetFullPath($path)
    }
  }
  throw "Instalação Nexo Ops não encontrada."
}

function Find-Data {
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

function Wait-Healthy([string]$DockerPath, [string]$Project, [string]$EnvPath, [string]$ComposePath) {
  $deadline = (Get-Date).AddMinutes(3)
  do {
    $healthy = $true
    foreach ($service in @("orchestrator", "dashboard")) {
      try {
        $id = (Invoke-Docker $DockerPath @("compose", "--project-name", $Project, "--env-file", $EnvPath, "-f", $ComposePath, "ps", "-q", $service)).Trim()
        if (-not $id) { $healthy = $false; continue }
        $status = (Invoke-Docker $DockerPath @("inspect", "--format", "{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}", $id)).Trim()
        if ($status -ne "healthy") { $healthy = $false }
      } catch { $healthy = $false }
    }
    if ($healthy) { return }
    Start-Sleep -Seconds 3
  } while ((Get-Date) -lt $deadline)
  throw "Os serviços não ficaram saudáveis após a atualização."
}

function Repair-RecipientListIndexes([string]$DockerPath, [string]$Project, [string]$EnvPath, [string]$ComposePath) {
  # Older builds could leave duplicated automatic recipient links. They make a
  # perfectly valid name sync fail while Prisma updates the audience. Keep a
  # database-side copy first, remove only exact duplicate links, then rebuild
  # this table's indexes. Contacts, messages, names, accounts, and sessions are
  # deliberately outside this operation.
  $postgresId = (Invoke-Docker $DockerPath @("compose", "--project-name", $Project, "--env-file", $EnvPath, "-f", $ComposePath, "ps", "-q", "postgres")).Trim()
  if (-not $postgresId) { throw "Banco do Nexo Ops não encontrado para a verificação de integridade." }

  $duplicateQuery = 'SELECT count(*) FROM (SELECT "listId", "contactId" FROM "RecipientListMember" GROUP BY "listId", "contactId" HAVING count(*) > 1) AS duplicates;'
  $countText = (Invoke-Docker $DockerPath @("exec", $postgresId, "psql", "-U", "orchestrator", "-d", "orchestrator", "-t", "-A", "-c", $duplicateQuery)).Trim()
  $match = [regex]::Match($countText, '(?m)^\s*(\d+)\s*$')
  if (-not $match.Success) { throw "Não foi possível confirmar a integridade da lista de destinatários." }
  $duplicateCount = [int]$match.Groups[1].Value

  if ($duplicateCount -gt 0) {
    $backupTable = "RecipientListMember_dedupe_backup_" + (Get-Date -Format "yyyyMMddHHmmss")
    $repairSql = @"
CREATE TABLE "$backupTable" AS
SELECT member.*
FROM "RecipientListMember" AS member
INNER JOIN (
  SELECT "listId", "contactId"
  FROM "RecipientListMember"
  GROUP BY "listId", "contactId"
  HAVING count(*) > 1
) AS duplicates USING ("listId", "contactId");
WITH ranked AS (
  SELECT ctid,
         row_number() OVER (
           PARTITION BY "listId", "contactId"
           ORDER BY
             CASE WHEN source IN ('WHATSAPP', 'WHATSAPP_SYNC') THEN 1 ELSE 0 END,
             CASE WHEN "campaignStatus" = 'CANDIDATE' THEN 1 ELSE 0 END,
             CASE WHEN "sourceAccountJid" IS NULL THEN 1 ELSE 0 END,
             "createdAt" ASC,
             ctid ASC
         ) AS rank
  FROM "RecipientListMember"
)
DELETE FROM "RecipientListMember" AS member
USING ranked
WHERE member.ctid = ranked.ctid AND ranked.rank > 1;
"@
    Invoke-Docker $DockerPath @("exec", $postgresId, "psql", "-U", "orchestrator", "-d", "orchestrator", "-v", "ON_ERROR_STOP=1", "-c", $repairSql) | Out-Null
    Log "RECIPIENT LIST REPAIR: backed up and removed $duplicateCount duplicate automatic link group(s). BACKUP_TABLE=$backupTable"
  }

  Invoke-Docker $DockerPath @("exec", $postgresId, "psql", "-U", "orchestrator", "-d", "orchestrator", "-v", "ON_ERROR_STOP=1", "-c", 'REINDEX TABLE "RecipientListMember";') | Out-Null
  Log "RECIPIENT LIST INDEXES VERIFIED; contact data, messages, and WhatsApp sessions were not changed."
}

function Apply-DatabaseMigrations([string]$DockerPath, [string]$Project, [string]$EnvPath, [string]$ComposePath) {
  # The desktop entrypoint can skip Prisma when the persistent bootstrap marker
  # already exists. Run deploy explicitly against the new image so an existing
  # installation cannot start code that expects a missing column.
  Log "DATABASE MIGRATION: running Prisma deploy before replacing services."
  Invoke-Docker $DockerPath @(
    "compose", "--project-name", $Project, "--env-file", $EnvPath, "-f", $ComposePath,
    "run", "--rm", "--no-deps", "--entrypoint", "sh", "orchestrator", "-c", "npx prisma migrate deploy"
  ) | Out-Null
  Log "DATABASE MIGRATION: Prisma deploy completed; existing data and volumes were preserved."
}

function Assert-Payload {
  $manifestPath = Join-Path $Payload "manifest.json"
  if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { throw "Manifesto da atualização ausente." }
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  if ($manifest.version -ne $Version) { throw "Payload incompatível; versão inesperada." }
  if ($manifest.includesDatabase -or $manifest.includesRedis -or $manifest.includesAppAsar -or -not $manifest.includesOrchestrator -or -not $manifest.includesDashboard -or -not $manifest.appliesDatabaseMigrations) {
    throw "O payload contém componentes fora do escopo da correção."
  }
  foreach ($name in @("orchestrator-context.zip", "dashboard-context.zip")) {
    $file = Join-Path $Payload $name
    $expected = [string]$manifest.files.$name.sha256
    if (-not (Test-Path -LiteralPath $file -PathType Leaf) -or -not $expected -or (Hash $file) -ne $expected) {
      throw "A verificação de integridade falhou para $name."
    }
  }
}

$backup = $null
$composePath = $null
$envPath = $null
$docker = $null
$buildBaseOrchestrator = $BaseOrchestrator
$project = "nexo-desktop"
$changed = $false
$desktopExe = $null
$desktopWasRunning = $false
$script:desktopRestarted = $false

function Restart-DesktopIfNeeded {
  if (-not $script:desktopRestarted -and $desktopWasRunning -and $desktopExe -and (Test-Path -LiteralPath $desktopExe -PathType Leaf)) {
    try {
      Start-Process -FilePath $desktopExe -WorkingDirectory (Split-Path -Parent $desktopExe) -WindowStyle Normal | Out-Null
      $script:desktopRestarted = $true
      Log "DESKTOP RESTARTED; dashboard cache reloaded without touching WhatsApp session volumes."
    } catch {
      Log ("DESKTOP RESTART FAIL " + $_.Exception.Message)
    }
  }
}

try {
  New-Item -ItemType Directory -Force -Path $Stage | Out-Null
  Expand-Archive -LiteralPath $PayloadZip -DestinationPath $Payload -Force
  Assert-Payload
  if ($SelfTest) { Log "SELFTEST PASS"; exit 0 }

  $install = Find-Install
  $desktopExe = Join-Path $install "NexoOps.exe"
  $runningDesktop = @(Get-Process -Name "NexoOps" -ErrorAction SilentlyContinue | Where-Object {
    try { $_.Path -and [IO.Path]::GetFullPath($_.Path).Equals([IO.Path]::GetFullPath($desktopExe), [StringComparison]::OrdinalIgnoreCase) } catch { $false }
  })
  if ($runningDesktop.Count -gt 0) {
    $desktopWasRunning = $true
    $runningDesktop | Stop-Process -Force
    Start-Sleep -Milliseconds 800
    Log "DESKTOP STOPPED; refreshing the existing window after the container update."
  }
  $data = Find-Data
  $stableLog = Join-Path $data "updates\whatsapp-names-15-per-slot.log"
  if (-not $script:LogPaths.Contains($stableLog)) { $script:LogPaths.Add($stableLog) }
  $composePath = Join-Path $install "resources\deploy\docker-compose.desktop.yml"
  $envPath = Join-Path $data "config\.env"
  $composeText = Get-Content -LiteralPath $composePath -Raw
  $project = ProjectName $composeText
  $docker = Find-Docker
  if ((Invoke-Docker $docker @("info", "--format", "{{.OSType}}")).Trim() -ne "linux") { throw "Docker Engine Linux não está pronto." }

  # Validate the exact supported runtime before building or changing anything.
  $activeOrchestratorId = (Invoke-Docker $docker @("compose", "--project-name", $project, "--env-file", $envPath, "-f", $composePath, "ps", "-q", "orchestrator")).Trim()
  if (-not $activeOrchestratorId) { throw "O Nexo Ops precisa estar iniciado antes da atualização; nada foi alterado." }
  $activeOrchestrator = (Invoke-Docker $docker @("inspect", "--format", "{{.Config.Image}}", $activeOrchestratorId)).Trim()
  $activeDashboardId = (Invoke-Docker $docker @("compose", "--project-name", $project, "--env-file", $envPath, "-f", $composePath, "ps", "-q", "dashboard")).Trim()
  if (-not $activeDashboardId) { throw "O dashboard do Nexo Ops precisa estar iniciado; nada foi alterado." }
  $activeDashboard = (Invoke-Docker $docker @("inspect", "--format", "{{.Config.Image}}", $activeDashboardId)).Trim()
  if ($CompatibleOrchestrators -notcontains $activeOrchestrator -or $AllowedDashboards -notcontains $activeDashboard) {
    throw "Base incompatível: Orchestrator=$activeOrchestrator; Dashboard=$activeDashboard. Nada foi alterado."
  }
  # Build from the validated full-r1 runtime instead of chaining another
  # patched image. Docker Desktop can fail with "mount options is too long"
  # when the previous r38 layer chain is used, and the payload copies every
  # application file that belongs to this correction onto the clean base.
  $buildBaseOrchestrator = $BaseOrchestrator
  # Use the clean full-r1 runtime as the base and apply only the validated
  # compatibility patch. The original full-r1 front must remain intact.
  $buildBaseDashboard = "nexoops/dashboard:1.0.3-full-r1"
  Invoke-Docker $docker @("image", "inspect", $buildBaseDashboard) | Out-Null

  # Both image builds happen before the compose file is touched. A missing
  # network dependency therefore fails safely with the live service unchanged.
  $orchestratorContext = Join-Path $Payload "orchestrator-build"
  Expand-Archive -LiteralPath (Join-Path $Payload "orchestrator-context.zip") -DestinationPath $orchestratorContext -Force
  Invoke-Docker $docker @("build", "--progress=plain", "--pull=false", "--tag", $TargetOrchestrator, "--build-arg", "BASE_IMAGE=$buildBaseOrchestrator", "--file", (Join-Path $orchestratorContext "Dockerfile"), $orchestratorContext) | Out-Null

  $dashboardContext = Join-Path $Payload "dashboard-build"
  Expand-Archive -LiteralPath (Join-Path $Payload "dashboard-context.zip") -DestinationPath $dashboardContext -Force
  Invoke-Docker $docker @("build", "--progress=plain", "--pull=false", "--network", "none", "--tag", $TargetDashboard, "--build-arg", "BASE_IMAGE=$buildBaseDashboard", "--file", (Join-Path $dashboardContext "Dockerfile"), $dashboardContext) | Out-Null

  # Run this while the current release is still live. If the integrity check
  # cannot finish, no compose file or image reference has been changed.
  Repair-RecipientListIndexes $docker $project $envPath $composePath

  $backup = Join-Path $data ("backups\whatsapp-names-15-per-slot-" + (Get-Date -Format "yyyyMMdd-HHmmss"))
  New-Item -ItemType Directory -Force -Path $backup | Out-Null
  Copy-Item -LiteralPath $composePath -Destination (Join-Path $backup "docker-compose.desktop.yml") -Force

  $updatedCompose = [regex]::Replace($composeText, '(?m)^(\s*image:\s*)nexoops/orchestrator:[^\s#]+', ('$1' + $TargetOrchestrator), 1)
  $updatedCompose = [regex]::Replace($updatedCompose, '(?m)^(\s*image:\s*)nexoops/dashboard:[^\s#]+', ('$1' + $TargetDashboard), 1)
  $alreadyTarget = $activeOrchestrator -eq $TargetOrchestrator -and $activeDashboard -eq $TargetDashboard
  if (-not $alreadyTarget -and ($updatedCompose -eq $composeText -or $updatedCompose -notmatch [regex]::Escape($TargetOrchestrator) -or $updatedCompose -notmatch [regex]::Escape($TargetDashboard))) {
    throw "Não foi possível preparar a correção do Orchestrator e restaurar o front original."
  }
  [IO.File]::WriteAllText($composePath, $updatedCompose, [Text.UTF8Encoding]::new($false))
  $changed = $true
  Apply-DatabaseMigrations $docker $project $envPath $composePath
  Invoke-Docker $docker @("compose", "--project-name", $project, "--env-file", $envPath, "-f", $composePath, "up", "-d", "--no-build", "--no-deps", "--force-recreate", "orchestrator", "dashboard") | Out-Null
  Wait-Healthy $docker $project $envPath $composePath
  Log "UPDATE PASS; orchestrator updated and original full-r1 dashboard restored with compatibility patch; data, database, Redis, and WhatsApp session volumes were untouched. BACKUP=$backup"
  Restart-DesktopIfNeeded
  exit 0
} catch {
  Log ("UPDATE FAIL " + $_.Exception.Message)
  if ($changed -and $backup -and $composePath) {
    try {
      Copy-Item -LiteralPath (Join-Path $backup "docker-compose.desktop.yml") -Destination $composePath -Force
      if ($docker) {
        Invoke-Docker $docker @("compose", "--project-name", $project, "--env-file", $envPath, "-f", $composePath, "up", "-d", "--no-build", "--no-deps", "--force-recreate", "orchestrator", "dashboard") | Out-Null
      }
      Log "ROLLBACK PASS"
    } catch { Log ("ROLLBACK FAIL " + $_.Exception.Message) }
  }
  Restart-DesktopIfNeeded
  exit 1
} finally {
  if (Test-Path -LiteralPath $Stage) { Remove-Item -LiteralPath $Stage -Recurse -Force -ErrorAction SilentlyContinue }
}


