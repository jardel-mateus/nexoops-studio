[CmdletBinding()]
param([switch]$SkipBuild, [switch]$KeepStage)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
Add-Type -AssemblyName System.IO.Compression.FileSystem

$Root = "C:\Users\Pc\Downloads\projetos\whats"
$Stage = Join-Path $Root ".runtime\contact-names-slot-fix-stage"
$Source = Join-Path $Stage "orchestrator"
$Payload = Join-Path $Stage "payload"
$Out = Join-Path $Root "dist-release\updates"
$Artifact = Join-Path $Out "NexoOps-1.0.2-Contact-Names-Slot-Fix.exe"
$Version = "1.0.2-contact-names-slot-fix"
$Apply = Join-Path $PSScriptRoot "apply-contact-names-slot-fix.ps1"
$Nsis = Join-Path $env:LOCALAPPDATA "electron-builder\Cache\nsis\nsis-3.0.4.1\makensis.exe"
$NsisFile = Join-Path $PSScriptRoot "updater-contact-names-slot-fix.nsi"

function Hash([string]$Path) { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() }
function Step([string]$Name, [scriptblock]$Action) {
  Write-Host "== $Name ==" -ForegroundColor Cyan
  & $Action
  if ($LASTEXITCODE -ne 0) { throw "$Name falhou com código $LASTEXITCODE" }
}

if (-not (Test-Path $Nsis -PathType Leaf)) { throw "makensis não encontrado: $Nsis" }
if (Test-Path $Stage) { Remove-Item $Stage -Recurse -Force }
if (Test-Path $Artifact) { Remove-Item $Artifact -Force }
New-Item -ItemType Directory -Force -Path @($Source, (Join-Path $Payload "orchestrator-context\dist"), (Join-Path $Payload "orchestrator-context\prisma-client"), $Out) | Out-Null

try {
  # Começa no checkpoint funcional 1.0.2 e reaplica apenas os dois módulos
  # autorizados. Isso impede que favoritos, reações, mídia ou mudanças de UI
  # dos hotfixes recentes entrem neste delta.
  Step "Preparar fonte 1.0.2" {
    $archive = Join-Path $Stage "orchestrator-base.zip"
    & git archive --format=zip --output=$archive 6990b90 orchestrator
    if ($LASTEXITCODE -ne 0) { throw "Não foi possível extrair a base 1.0.2." }
    Expand-Archive -LiteralPath $archive -DestinationPath $Stage -Force
    $Source = Join-Path $Stage "orchestrator"
    Copy-Item (Join-Path $Root "orchestrator\src\application\contact-identity-service.ts") (Join-Path $Source "src\application\contact-identity-service.ts") -Force
    Copy-Item (Join-Path $Root "orchestrator\src\application\whatsapp-directory-service.ts") (Join-Path $Source "src\application\whatsapp-directory-service.ts") -Force
    $directory = Get-Content (Join-Path $Source "src\application\whatsapp-directory-service.ts") -Raw
    $directory = $directory.Replace(", syncMemberships: false", "")
    [IO.File]::WriteAllText((Join-Path $Source "src\application\whatsapp-directory-service.ts"), $directory, [Text.UTF8Encoding]::new($false))
    $inboxPath = Join-Path $Source "src\application\inbox-service.ts"
    $inbox = (Get-Content $inboxPath -Raw).Replace("`r`n", "`n")
    $helper = @'
function isPrivateConversationJid(value: string | null | undefined): boolean {
  const jid = value?.trim().toLowerCase().replace(/:\d+(?=@)/, "") ?? "";
  if (!jid || jid.includes("-")) return false;
  if (["@g.us", "@newsletter", "@broadcast", "@status", "@system"].some((suffix) => jid.endsWith(suffix))) return false;
  const separator = jid.lastIndexOf("@");
  if (separator < 1) return false;
  const server = jid.slice(separator + 1);
  return server === "s.whatsapp.net" || server === "c.us" || server === "lid";
}
'@
    $needle = @'
function normalizePhone(value: string | null | undefined): string | null {
  const digits = (value ?? "").replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 15 ? `+${digits}` : null;
}

'@
    if (-not $inbox.Contains($needle)) { throw "Formato inesperado do InboxService 1.0.2." }
    $inbox = $inbox.Replace($needle, $needle + "`n" + $helper.Trim() + "`n")
    $inbox = $inbox.Replace("    await Promise.allSettled(`n      live.map((identity) => this.sessions.reconcileCurrentConversationOwnership(identity.instanceId)),`n    );`n", "")
    $inbox = $inbox.Replace("    const rows = await this.db.conversation.findMany({", "    const rows = (await this.db.conversation.findMany({")
    $inbox = $inbox.Replace("      },`n    });`n    const localAccountNames", "      },`n    })).filter((row) => isPrivateConversationJid(row.contactJid));`n    const localAccountNames")
    if (-not $inbox.Contains("isPrivateConversationJid(row.contactJid)")) { throw "Filtro de conversa privada não foi aplicado." }
    [IO.File]::WriteAllText($inboxPath, $inbox, [Text.UTF8Encoding]::new($false))
  }
  New-Item -ItemType Junction -Path (Join-Path $Source "node_modules") -Target (Join-Path $Root "orchestrator\node_modules") | Out-Null
  if (-not $SkipBuild) {
    Step "Gerar Prisma client da base" { npm --prefix $Source run prisma:generate }
    Step "Build Orchestrator mínimo" { npm --prefix $Source run build }
  }
  Copy-Item (Join-Path $Source "dist\*") (Join-Path $Payload "orchestrator-context\dist") -Recurse -Force
  Copy-Item (Join-Path $Source "node_modules\.prisma\client") (Join-Path $Payload "orchestrator-context\prisma-client") -Recurse -Force
  Copy-Item (Join-Path $Source "prisma\schema.prisma") (Join-Path $Payload "orchestrator-context\schema.prisma") -Force
  Copy-Item (Join-Path $PSScriptRoot "Dockerfile.orchestrator-contact-names-slot-fix") (Join-Path $Payload "orchestrator-context\Dockerfile") -Force
  $context = Join-Path $Payload "orchestrator-context"
  $contextZip = Join-Path $Payload "orchestrator-context.zip"
  [IO.Compression.ZipFile]::CreateFromDirectory($context, $contextZip, [IO.Compression.CompressionLevel]::Optimal, $false)
  Remove-Item $context -Recurse -Force
  $contextHash = Hash $contextZip
  $manifest = [ordered]@{
    product = "Nexo Ops Contact Names and Slot Isolation Fix"
    version = $Version
    baseOrchestrator = "nexoops/orchestrator:1.0.2"
    baseDashboard = "nexoops/dashboard:1.0.2"
    builtAt = [DateTime]::UtcNow.ToString("o")
    databaseSchemaChanged = $false
    includesDashboard = $false
    includesOrchestrator = $true
    includesPostgres = $false
    includesRedis = $false
    includesAppAsar = $false
    preservesVolumesAndSessions = $true
    correction = "Somente isolamento de contatos/conversas por instanceId e accountIdentityJid, filtro de JIDs não privados e prioridade de nomes WhatsApp por slot"
    files = [ordered]@{ "orchestrator-context.zip" = [ordered]@{ sha256 = $contextHash; sizeBytes = (Get-Item $contextZip).Length } }
  }
  [IO.File]::WriteAllText((Join-Path $Payload "contact-names-slot-fix-manifest.json"), ($manifest | ConvertTo-Json -Depth 8), [Text.UTF8Encoding]::new($false))
  $payloadZip = Join-Path $Stage "contact-names-slot-fix-payload.zip"
  [IO.Compression.ZipFile]::CreateFromDirectory($Payload, $payloadZip, [IO.Compression.CompressionLevel]::Optimal, $false)
  Step "Selftest do payload" { & powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File $Apply -PayloadZip $payloadZip -SelfTest }
  Step "Compilação NSIS" { & $Nsis "/V3" "/INPUTCHARSET" "UTF8" "/DOUTPUT_FILE=$Artifact" "/DAPPLY_SCRIPT=$Apply" "/DPAYLOAD_ZIP=$payloadZip" $NsisFile }
  if (-not (Test-Path $Artifact -PathType Leaf)) { throw "NSIS não gerou o executável." }
  $item = Get-Item $Artifact
  $result = [ordered]@{ file = $Artifact; sizeBytes = $item.Length; sha256 = Hash $Artifact; version = $Version; manifest = $manifest }
  $result | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $Out "NexoOps-1.0.2-Contact-Names-Slot-Fix.validation.json") -Encoding UTF8
  Write-Host "EXE=$Artifact"
  Write-Host "SIZE=$($item.Length)"
  Write-Host "SHA256=$((Hash $Artifact))"
}
finally {
  if (-not $KeepStage -and (Test-Path $Stage)) { Remove-Item $Stage -Recurse -Force -ErrorAction SilentlyContinue }
}
