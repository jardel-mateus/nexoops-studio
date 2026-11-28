# Cancela um multi-envio que ficou travado (ex.: um chip caiu em análise e a
# versão instalada não deixa clicar em Cancelar). Faz o mesmo que o botão
# Cancelar: a campanha fica "STOPPED" e só os contatos ainda NÃO enviados são
# cancelados. Nada já enviado, nenhuma conversa e nenhum chip é alterado.
#
# Uso (PowerShell, na máquina onde o Nexo Ops está instalado e aberto):
#   powershell -ExecutionPolicy Bypass -File .\cancelar-multienvio-travado.ps1
[CmdletBinding()]
param([string]$CampaignId)

$ErrorActionPreference = "Stop"

$container = docker ps --format "{{.Names}}" | Where-Object { $_ -match 'nexo.*postgres' } | Select-Object -First 1
if (-not $container) { throw "Banco do Nexo Ops não encontrado. Abra o Nexo Ops e tente de novo." }
Write-Host "Banco: $container" -ForegroundColor DarkCyan

function Invoke-Sql([string]$Sql) {
  $temp = [IO.Path]::GetTempFileName()
  try {
    [IO.File]::WriteAllText($temp, $Sql, (New-Object Text.UTF8Encoding $false))
    docker cp $temp "${container}:/tmp/nexo-cancel.sql" | Out-Null
    $output = docker exec $container sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f /tmp/nexo-cancel.sql'
    if ($LASTEXITCODE -ne 0) { throw "O banco recusou o comando." }
    return $output
  } finally {
    Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
  }
}

Write-Host "`nMulti-envios em andamento:" -ForegroundColor Cyan
Invoke-Sql @'
SELECT c.id,
       c.status,
       left(regexp_replace(c.template, '\s+', ' ', 'g'), 50) AS mensagem,
       (SELECT count(*) FROM "MultiRegionContactTarget" t WHERE t."campaignId" = c.id AND t.status = 'SENT') AS enviados,
       (SELECT count(*) FROM "MultiRegionContactTarget" t WHERE t."campaignId" = c.id AND t.status IN ('DRAFT','QUEUED','PROCESSING')) AS pendentes
FROM "MultiRegionCampaign" c
WHERE c.status IN ('RUNNING','PAUSED')
ORDER BY c."createdAt" DESC;
'@ | ForEach-Object { Write-Host $_ }

if (-not $CampaignId) {
  $CampaignId = (Read-Host "`nCole o id da campanha para cancelar (ou Enter para sair)").Trim()
}
if (-not $CampaignId) { Write-Host "Nada foi alterado."; exit 0 }
if ($CampaignId -notmatch '^[0-9a-fA-F-]{36}$') { throw "Id inválido: $CampaignId" }

$confirm = Read-Host "Cancelar a campanha $CampaignId? Os contatos ainda não enviados não serão enviados. Digite SIM"
if ($confirm -ne "SIM") { Write-Host "Nada foi alterado."; exit 0 }

$result = Invoke-Sql @"
BEGIN;
UPDATE "MultiRegionCampaign" SET status = 'STOPPED', "completedAt" = now(), "nextRoundAt" = NULL, "updatedAt" = now()
 WHERE id = '$CampaignId' AND status IN ('RUNNING','PAUSED');
UPDATE "MultiRegionContactTarget" SET status = 'CANCELLED', "errorCode" = 'CAMPAIGN_STOPPED', "errorDetail" = 'Cancelado antes do transporte.', "updatedAt" = now()
 WHERE "campaignId" = '$CampaignId' AND status IN ('DRAFT','QUEUED');
UPDATE "MultiRegionCampaignTarget" SET status = 'CANCELLED', "errorCode" = 'CAMPAIGN_STOPPED', "errorDetail" = 'Cancelado antes do transporte.', "updatedAt" = now()
 WHERE "campaignId" = '$CampaignId' AND status IN ('DRAFT','QUEUED');
COMMIT;
"@
$result | ForEach-Object { Write-Host $_ }
Write-Host "`nPronto. Feche e reabra a Central de Envios para ver a campanha encerrada." -ForegroundColor Green
