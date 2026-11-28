# Diagnóstico SOMENTE LEITURA dos envios por chip (nada é alterado).
# Compara o ritmo de cada número nos multi-envios dos últimos dias, para ver
# por que um chip (ex.: 1A) cai em análise e os outros não.
#
# Uso (PowerShell, na máquina onde o Nexo Ops está instalado e aberto):
#   powershell -ExecutionPolicy Bypass -File .\diagnostico-chips.ps1
#   powershell -ExecutionPolicy Bypass -File .\diagnostico-chips.ps1 -Dias 7
[CmdletBinding()]
param([ValidateRange(1, 60)][int]$Dias = 3)

$ErrorActionPreference = "Stop"
$container = docker ps --format "{{.Names}}" | Where-Object { $_ -match 'nexo.*postgres' } | Select-Object -First 1
if (-not $container) { throw "Banco do Nexo Ops não encontrado. Abra o Nexo Ops e tente de novo." }

$sql = @"
\pset footer off
\echo '=== Envios de multi-envio por chip (últimos $Dias dias) ==='
\echo 'enviados | maior qtd em 1 hora | maior qtd em 30 min | contatos que NUNCA escreveram para esse chip | falhas'
WITH sent AS (
  SELECT t."instanceId", t."sentAt", t.jid, t."pnJid", t.lid, t."resolvedSendJid"
  FROM "MultiRegionContactTarget" t
  WHERE t.status = 'SENT' AND t."sentAt" > now() - interval '$Dias days'
), per_hour AS (
  SELECT a."instanceId", max(cnt) AS max_1h FROM (
    SELECT s1."instanceId", s1."sentAt", (SELECT count(*) FROM sent s2 WHERE s2."instanceId" = s1."instanceId" AND s2."sentAt" BETWEEN s1."sentAt" AND s1."sentAt" + interval '1 hour') AS cnt
    FROM sent s1) a GROUP BY a."instanceId"
), per_30 AS (
  SELECT a."instanceId", max(cnt) AS max_30m FROM (
    SELECT s1."instanceId", (SELECT count(*) FROM sent s2 WHERE s2."instanceId" = s1."instanceId" AND s2."sentAt" BETWEEN s1."sentAt" AND s1."sentAt" + interval '30 minutes') AS cnt
    FROM sent s1) a GROUP BY a."instanceId"
), cold AS (
  SELECT s."instanceId", count(*) FILTER (WHERE NOT EXISTS (
    SELECT 1 FROM "InboundMessage" m
    WHERE m."instanceId" = s."instanceId" AND m."fromMe" = false
      AND (m."contactJid" IN (s.jid, s."pnJid", s.lid, s."resolvedSendJid") OR m."remoteJid" IN (s.jid, s."pnJid", s.lid, s."resolvedSendJid"))
  )) AS never_wrote
  FROM sent s GROUP BY s."instanceId"
), failed AS (
  SELECT t."instanceId", count(*) AS falhas FROM "MultiRegionContactTarget" t
  WHERE t.status IN ('FAILED','SKIPPED') AND coalesce(t."failedAt", t."updatedAt") > now() - interval '$Dias days'
  GROUP BY t."instanceId"
)
SELECT i.code AS chip,
       count(s.*) AS enviados,
       coalesce(h.max_1h, 0) AS max_1h,
       coalesce(m.max_30m, 0) AS max_30min,
       coalesce(c.never_wrote, 0) AS nunca_escreveram,
       CASE WHEN count(s.*) > 0 THEN round(100.0 * coalesce(c.never_wrote, 0) / count(s.*)) ELSE 0 END AS pct_frios,
       coalesce(f.falhas, 0) AS falhas
FROM "Instance" i
JOIN sent s ON s."instanceId" = i.id
LEFT JOIN per_hour h ON h."instanceId" = i.id
LEFT JOIN per_30 m ON m."instanceId" = i.id
LEFT JOIN cold c ON c."instanceId" = i.id
LEFT JOIN failed f ON f."instanceId" = i.id
GROUP BY i.code, h.max_1h, m.max_30m, c.never_wrote, f.falhas
ORDER BY enviados DESC;

\echo ''
\echo '=== Envios por dia e chip ==='
SELECT to_char(date_trunc('day', t."sentAt" AT TIME ZONE 'America/Sao_Paulo'), 'DD/MM') AS dia, i.code AS chip, count(*) AS enviados
FROM "MultiRegionContactTarget" t JOIN "Instance" i ON i.id = t."instanceId"
WHERE t.status = 'SENT' AND t."sentAt" > now() - interval '$Dias days'
GROUP BY 1, 2, date_trunc('day', t."sentAt" AT TIME ZONE 'America/Sao_Paulo')
ORDER BY date_trunc('day', t."sentAt" AT TIME ZONE 'America/Sao_Paulo') DESC, 3 DESC
LIMIT 40;

\echo ''
\echo '=== Quedas e desconexões registradas ==='
SELECT to_char(a."createdAt" AT TIME ZONE 'America/Sao_Paulo', 'DD/MM HH24:MI') AS quando, i.code AS chip, a.event, left(a.payload::text, 120) AS detalhe
FROM "AuditLog" a LEFT JOIN "Instance" i ON i.id = a."instanceId"
WHERE a."createdAt" > now() - interval '$Dias days'
  AND (a.event ILIKE '%logged_out%' OR a.event ILIKE '%logout%' OR a.event ILIKE '%disconnect%' OR a.event ILIKE '%banned%' OR a.event ILIKE '%restrict%')
ORDER BY a."createdAt" DESC
LIMIT 30;
"@

$temp = [IO.Path]::GetTempFileName()
try {
  [IO.File]::WriteAllText($temp, $sql, (New-Object Text.UTF8Encoding $false))
  docker cp $temp "${container}:/tmp/nexo-diagnostico.sql" | Out-Null
  docker exec $container sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f /tmp/nexo-diagnostico.sql'
} finally {
  Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
}
