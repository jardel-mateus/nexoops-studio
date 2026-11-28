[CmdletBinding()]
param(
  [switch]$SkipBuild,
  [switch]$KeepStage
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
Add-Type -AssemblyName System.IO.Compression.FileSystem

$Root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot "..\.."))
$Stage = Join-Path $Root ".runtime\whatsapp-names-15-per-slot-stage"
$Payload = Join-Path $Stage "payload"
$Output = Join-Path $Root "dist-release\updates"
$Artifact = Join-Path $Output "NexoOps-WhatsApp-Nomes-Respostas-r54.exe"
$Validation = Join-Path $Output "NexoOps-WhatsApp-Nomes-Respostas-r54.validation.json"
$Version = "1.0.3-whatsapp-names-replies-r54"
$BaseOrchestrator = "nexoops/orchestrator:1.0.3-full-r1"
$BaseDashboard = "nexoops/dashboard:1.0.3-full-r1"
$Nsis = Join-Path $env:LOCALAPPDATA "electron-builder\Cache\nsis\nsis-3.0.4.1\makensis.exe"
$Apply = Join-Path $PSScriptRoot "apply-whatsapp-names-15-per-slot.ps1"
$NsisFile = Join-Path $PSScriptRoot "updater-whatsapp-names-15-per-slot.nsi"
$OrchestratorDockerfile = Join-Path $PSScriptRoot "Dockerfile.orchestrator-whatsapp-names-15-per-slot"
$DashboardDockerfile = Join-Path $PSScriptRoot "Dockerfile.dashboard-whatsapp-names-15-per-slot"
$DashboardPatch = Join-Path $PSScriptRoot "patch-dashboard-default-selection.mjs"
$BaileysAppStatePatch = Join-Path $PSScriptRoot "patch-baileys-app-state.mjs"

function Hash([string]$Path) { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() }
function Step([string]$Name, [scriptblock]$Action) {
  Write-Host "== $Name ==" -ForegroundColor Cyan
  & $Action
  if ($LASTEXITCODE -ne 0) { throw "$Name falhou com código $LASTEXITCODE" }
}
function Invoke-Docker([string[]]$Arguments) {
  & docker.exe @Arguments
  if ($LASTEXITCODE -ne 0) { throw "Docker falhou: $($Arguments -join ' ')" }
}

if (-not (Test-Path -LiteralPath $Nsis -PathType Leaf)) { throw "makensis não encontrado: $Nsis" }
if (-not (Get-Command docker.exe -ErrorAction SilentlyContinue)) { throw "Docker CLI não encontrado." }
if (Test-Path -LiteralPath $Stage) { Remove-Item -LiteralPath $Stage -Recurse -Force }
if (Test-Path -LiteralPath $Artifact) { Remove-Item -LiteralPath $Artifact -Force }
if (Test-Path -LiteralPath $Validation) { Remove-Item -LiteralPath $Validation -Force }

try {
  if (-not $SkipBuild) {
    Step "Build Orchestrator" { npm --prefix (Join-Path $Root "orchestrator") run build }
    # The customer requested the original full-r1 front. The local dashboard
    # bundle is intentionally not built or shipped in this updater.
  }

  $multiService = Get-Content -LiteralPath (Join-Path $Root "orchestrator\dist\application\multi-region-campaign-service.js") -Raw
  if ($multiService -notmatch "slotCounts" -or $multiService -notmatch "slot has not reached the round limit") {
    throw "A proteção de 15 por conta não foi encontrada no serviço compilado."
  }
  $contactService = Get-Content -LiteralPath (Join-Path $Root "orchestrator\dist\application\contact-service.js") -Raw
  if ($contactService -notmatch "connectNameSource" -or $contactService -notmatch "syncNames") {
    throw "A sincronização de nomes do WhatsApp não foi encontrada no serviço compilado."
  }
  $sessionManager = Get-Content -LiteralPath (Join-Path $Root "orchestrator\dist\infrastructure\baileys\session-manager.js") -Raw
  if ($sessionManager -notmatch "isStatusLikeJid" -or $sessionManager -notmatch "isStatusHistorySyncType" -or $sessionManager -notmatch "shouldSyncHistoryMessage" -or $sessionManager -notmatch "isGroupContactSource" -or $sessionManager -notmatch "availableContactsCache") {
    throw "Os filtros de status, histórico de Status e participantes de grupo não foram encontrados no serviço compilado."
  }
  $inboxService = Get-Content -LiteralPath (Join-Path $Root "orchestrator\dist\application\inbox-service.js") -Raw
  if ($inboxService -notmatch "statuses" -or $inboxService -notmatch "updates" -or $inboxService -notmatch "quotedMessageId" -or $inboxService -notmatch "isStatus") {
    throw "O filtro de status da inbox não foi encontrado no serviço compilado."
  }
  $httpApi = Get-Content -LiteralPath (Join-Path $Root "orchestrator\dist\presentation\http-api.js") -Raw
  if ($httpApi -notmatch "sourceMessageIds" -or $httpApi -notmatch "sources" -or $httpApi -notmatch "source" -or $httpApi -notmatch "quotedMessageId") {
    throw "A compatibilidade do encaminhamento de mensagens não foi encontrada na API compilada."
  }
  if ($httpApi -notmatch "/v1/admin/instance" -or $httpApi -notmatch "administrador-conversas") {
    throw "O endpoint da conta Administrador não foi encontrado na API compilada."
  }
  if (-not (Test-Path -LiteralPath $DashboardPatch -PathType Leaf)) {
    throw "O patch de compatibilidade do front full-r1 não foi encontrado."
  }
  $dashboardPatchText = Get-Content -LiteralPath $DashboardPatch -Raw
  if ($dashboardPatchText -notmatch "NEXOOPS_RESUME_REFRESH_R54" -or $dashboardPatchText -notmatch "NEXOOPS_CONVERSATION_SIZE_R13") {
    throw "O patch do front não contém a atualização de retorno/sincronização r54."
  }
  if ($sessionManager -notmatch "repairPersistedReadyState" -or $sessionManager -notmatch "120_000") {
    throw "A recuperação de sessão READY após reinício não foi encontrada no serviço compilado."
  }
  if ($sessionManager -notmatch "critical_unblock_low" -or $sessionManager -notmatch "resyncAppState" -or $sessionManager -notmatch "fullSnapshot" -or $sessionManager -notmatch "preferredCatalogSource" -or $sessionManager -notmatch "persistedPrivateJids") {
    throw "A sincronização segura dos nomes de contatos não foi encontrada no serviço compilado."
  }
  $orchestratorDockerfileText = Get-Content -LiteralPath $OrchestratorDockerfile -Raw
  if ($orchestratorDockerfileText -notmatch "COPY dist/application/multi-region-campaign-service\.js") {
    throw "O serviço compilado de multi-região não será copiado para a imagem final."
  }
  if (-not (Test-Path -LiteralPath (Join-Path $Root "orchestrator\prisma\migrations\20261014000100_inbox_message_reply\migration.sql") -PathType Leaf) -or -not (Test-Path -LiteralPath (Join-Path $Root "orchestrator\prisma\migrations\20261014000200_status_message_quarantine\migration.sql") -PathType Leaf)) {
    throw "As migrations de respostas citadas e quarentena de Status não foram encontradas."
  }
  if (-not (Test-Path -LiteralPath $BaileysAppStatePatch -PathType Leaf)) {
    throw "O reparo de snapshot do Baileys não foi encontrado."
  }

  $orchestratorContext = Join-Path $Payload "orchestrator-context"
  $dashboardContext = Join-Path $Payload "dashboard-context"
  New-Item -ItemType Directory -Force -Path @(
    (Join-Path $orchestratorContext "dist\application"),
    (Join-Path $orchestratorContext "dist\infrastructure\baileys"),
    (Join-Path $orchestratorContext "dist\presentation"),
    (Join-Path $orchestratorContext "prisma\migrations\20261014000100_inbox_message_reply"),
    (Join-Path $orchestratorContext "prisma\migrations\20261014000200_status_message_quarantine"),
    $dashboardContext,
    $Output
  ) | Out-Null

  $runtime = Join-Path $Root "orchestrator\dist"
  $files = @(
    @{ Source = "application\contact-identity-service.js"; Target = "dist\application\contact-identity-service.js" },
    @{ Source = "application\current-account-context.js"; Target = "dist\application\current-account-context.js" },
    @{ Source = "application\inbound-notification-filter.js"; Target = "dist\application\inbound-notification-filter.js" },
    @{ Source = "application\inbox-service.js"; Target = "dist\application\inbox-service.js" },
    @{ Source = "application\private-message-sender.js"; Target = "dist\application\private-message-sender.js" },
    @{ Source = "application\media-service.js"; Target = "dist\application\media-service.js" },
    @{ Source = "application\notification-service.js"; Target = "dist\application\notification-service.js" },
    @{ Source = "application\queue-query-service.js"; Target = "dist\application\queue-query-service.js" },
    @{ Source = "application\dashboard-query-service.js"; Target = "dist\application\dashboard-query-service.js" },
    @{ Source = "application\unread-reconciliation-service.js"; Target = "dist\application\unread-reconciliation-service.js" },
    @{ Source = "application\whatsapp-directory-service.js"; Target = "dist\application\whatsapp-directory-service.js" },
    @{ Source = "application\contact-service.js"; Target = "dist\application\contact-service.js" },
    @{ Source = "application\multi-region-campaign-service.js"; Target = "dist\application\multi-region-campaign-service.js" },
    @{ Source = "infrastructure\baileys\session-manager.js"; Target = "dist\infrastructure\baileys\session-manager.js" },
    @{ Source = "presentation\http-api.js"; Target = "dist\presentation\http-api.js" },
    @{ Source = "main.js"; Target = "dist\main.js" }
  )
  foreach ($file in $files) {
    $source = Join-Path $runtime $file.Source
    $target = Join-Path $orchestratorContext $file.Target
    if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw "Artefato ausente: $source" }
    Copy-Item -LiteralPath $source -Destination $target -Force
  }
  Copy-Item -LiteralPath (Join-Path $Root "orchestrator\prisma\schema.prisma") -Destination (Join-Path $orchestratorContext "prisma\schema.prisma") -Force
  Copy-Item -LiteralPath (Join-Path $Root "orchestrator\prisma\migrations\20261014000100_inbox_message_reply\migration.sql") -Destination (Join-Path $orchestratorContext "prisma\migrations\20261014000100_inbox_message_reply\migration.sql") -Force
  Copy-Item -LiteralPath (Join-Path $Root "orchestrator\prisma\migrations\20261014000200_status_message_quarantine\migration.sql") -Destination (Join-Path $orchestratorContext "prisma\migrations\20261014000200_status_message_quarantine\migration.sql") -Force
  Copy-Item -LiteralPath $OrchestratorDockerfile -Destination (Join-Path $orchestratorContext "Dockerfile") -Force
  Copy-Item -LiteralPath $BaileysAppStatePatch -Destination (Join-Path $orchestratorContext "patch-baileys-app-state.mjs") -Force

  $orchestratorZip = Join-Path $Payload "orchestrator-context.zip"
  [IO.Compression.ZipFile]::CreateFromDirectory($orchestratorContext, $orchestratorZip, [IO.Compression.CompressionLevel]::Optimal, $false)
  Remove-Item -LiteralPath $orchestratorContext -Recurse -Force

  Copy-Item -LiteralPath $DashboardDockerfile -Destination (Join-Path $dashboardContext "Dockerfile") -Force
  # Keep the full-r1 dashboard image and apply only the compatibility patch;
  # copying local dist/public here was the regression that changed the front.
  Copy-Item -LiteralPath $DashboardPatch -Destination (Join-Path $dashboardContext "patch-dashboard-default-selection.mjs") -Force
  $dashboardZip = Join-Path $Payload "dashboard-context.zip"
  [IO.Compression.ZipFile]::CreateFromDirectory($dashboardContext, $dashboardZip, [IO.Compression.CompressionLevel]::Optimal, $false)
  Remove-Item -LiteralPath $dashboardContext -Recurse -Force

  $manifest = [ordered]@{
    product = "Nexo Ops — isolamento por conta e multi-envio 15 por conta"
    version = $Version
    baseOrchestrator = $BaseOrchestrator
    baseDashboard = $BaseDashboard
    includesOrchestrator = $true
    includesDashboard = $true
    restoresDashboard = $true
    includesDatabase = $false
    appliesDatabaseMigrations = $true
    includesRedis = $false
    includesAppAsar = $false
    preservesContacts = $true
    preservesWhatsAppSessions = $true
    correction = "Nomes são lidos e persistidos automaticamente do catálogo/metadata atual do WhatsApp da própria conta (Baileys), inclusive emojis; o nome do WhatsApp substitui cache antigo; sem nome válido o número é exibido; cache por conta acelera a abertura sem misturar slots; conversas, notificações e contatos privados excluem grupos, status, broadcast e newsletter na ingestão e na leitura; o stream INITIAL_STATUS_V3 é bloqueado e seus IDs são marcados como isStatus para retirar também os registros legados sem apagar o histórico; cada slot conectado (1A, 1B, 2A, 2B...) é pré-selecionado e a audiência usa o código completo; migração registra mensagens citadas para resposta fiel e o preview clicável leva à mensagem original; encaminhamento usa o contrato atual e o legado; o painel contém um WhatsApp Administrador separado, exclusivo de conversas e fora de regiões/multi-envio; o dashboard permanece no front visual original full-r1 e recebe somente o patch compatível; a interface atualiza ao voltar do segundo plano, enquanto o listener e a sincronização de histórico permanecem no serviço mesmo com a janela fechada; o update aplica explicitamente as migrações Prisma pendentes sem apagar ou reescrever dados, Redis, volumes, credenciais ou sessões WhatsApp."
    files = [ordered]@{
      "orchestrator-context.zip" = [ordered]@{ sha256 = Hash $orchestratorZip; sizeBytes = (Get-Item -LiteralPath $orchestratorZip).Length }
      "dashboard-context.zip" = [ordered]@{ sha256 = Hash $dashboardZip; sizeBytes = (Get-Item -LiteralPath $dashboardZip).Length }
    }
  }
  [IO.File]::WriteAllText((Join-Path $Payload "manifest.json"), ($manifest | ConvertTo-Json -Depth 8), [Text.UTF8Encoding]::new($false))

  $payloadZip = Join-Path $Stage "whatsapp-names-15-per-slot-payload.zip"
  [IO.Compression.ZipFile]::CreateFromDirectory($Payload, $payloadZip, [IO.Compression.CompressionLevel]::Optimal, $false)

  Step "Selftest do payload" { & powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File $Apply -PayloadZip $payloadZip -SelfTest }

  # This validates the orchestrator overlay without touching the running compose project.
  $checkOrchestrator = "nexoops/orchestrator:$Version-buildcheck"
  $checkOrchestratorContext = Join-Path $Stage "check-orchestrator"
  Expand-Archive -LiteralPath $orchestratorZip -DestinationPath $checkOrchestratorContext -Force
  Step "Build-check Orchestrator" { Invoke-Docker @("build", "--progress=plain", "--pull=false", "--tag", $checkOrchestrator, "--build-arg", "BASE_IMAGE=$BaseOrchestrator", "--file", (Join-Path $checkOrchestratorContext "Dockerfile"), $checkOrchestratorContext) }

  $checkDashboard = "nexoops/dashboard:$Version-buildcheck"
  $checkDashboardContext = Join-Path $Stage "check-dashboard"
  Expand-Archive -LiteralPath $dashboardZip -DestinationPath $checkDashboardContext -Force
  Step "Build-check Dashboard" { Invoke-Docker @("build", "--progress=plain", "--pull=false", "--network", "none", "--tag", $checkDashboard, "--build-arg", "BASE_IMAGE=$BaseDashboard", "--file", (Join-Path $checkDashboardContext "Dockerfile"), $checkDashboardContext) }

  Step "Compilação NSIS" { & $Nsis "/V3" "/INPUTCHARSET" "UTF8" "/DOUTPUT_FILE=$Artifact" "/DAPPLY_SCRIPT=$Apply" "/DPAYLOAD_ZIP=$payloadZip" $NsisFile }
  if (-not (Test-Path -LiteralPath $Artifact -PathType Leaf)) { throw "NSIS não gerou o executável." }
  $result = [ordered]@{
    file = $Artifact
    sizeBytes = (Get-Item -LiteralPath $Artifact).Length
    sha256 = Hash $Artifact
    version = $Version
    selftest = "PASS"
    imageBuildCheck = "PASS"
    manifest = $manifest
  }
  $result | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $Validation -Encoding UTF8
  Write-Host "EXE=$Artifact"
  Write-Host "SHA256=$($result.sha256)"
} finally {
  if (-not $KeepStage -and (Test-Path -LiteralPath $Stage)) { Remove-Item -LiteralPath $Stage -Recurse -Force -ErrorAction SilentlyContinue }
}


