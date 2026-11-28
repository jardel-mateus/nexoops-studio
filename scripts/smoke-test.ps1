[CmdletBinding()]
param(
  [string]$AdminPassword
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

function Assert-Ok([string]$Name, [scriptblock]$Action) {
  try { & $Action; Write-Host "$Name`: OK" } catch { Write-Host "$Name`: FALHOU — $($_.Exception.Message)"; throw }
}

Assert-Ok "PostgreSQL" { & docker compose exec -T postgres pg_isready -U orchestrator -d orchestrator | Out-Null; if ($LASTEXITCODE -ne 0) { throw "pg_isready retornou $LASTEXITCODE" } }
Assert-Ok "Redis" { $value = & docker compose exec -T redis redis-cli ping; if ($LASTEXITCODE -ne 0 -or $value -notmatch "PONG") { throw "redis-cli não retornou PONG" } }
Assert-Ok "Orchestrator /health" { if ((Invoke-WebRequest -UseBasicParsing -Uri "http://localhost:3001/health").StatusCode -ne 200) { throw "status inesperado" } }
Assert-Ok "Orchestrator /health/ready" { if ((Invoke-WebRequest -UseBasicParsing -Uri "http://localhost:3001/health/ready").StatusCode -ne 200) { throw "status inesperado" } }
Assert-Ok "Dashboard /api/health" { if ((Invoke-WebRequest -UseBasicParsing -Uri "http://localhost:3000/api/health").StatusCode -ne 200) { throw "status inesperado" } }
Assert-Ok "Seed de 66 slots" { $count = (& docker compose exec -T postgres psql -U orchestrator -d orchestrator -tAc 'SELECT COUNT(*) FROM "Instance" WHERE "regionNumber" IS NOT NULL AND "slot" IS NOT NULL;').Trim(); if ($count -ne "66") { throw "esperado 66, recebido $count" } }

if (-not $AdminPassword) {
  $initialPasswordFile = Join-Path $Root ".runtime\initial-admin-password.txt"
  if (Test-Path -LiteralPath $initialPasswordFile) { $AdminPassword = (Get-Content -Raw -LiteralPath $initialPasswordFile).Trim() }
}
if (-not $AdminPassword) { throw "Informe -AdminPassword ou mantenha .runtime\initial-admin-password.txt para testar o proxy autenticado." }

Assert-Ok "Login administrativo" {
  $login = Invoke-WebRequest -UseBasicParsing -SessionVariable session -Method POST -Uri "http://localhost:3000/api/auth/login" -ContentType "application/json" -Body (@{ password = $AdminPassword } | ConvertTo-Json)
  if ($login.StatusCode -ne 200) { throw "status inesperado" }
  $script:SmokeSession = $session
}
Assert-Ok "Proxy Next.js e 66 posições" {
  $regions = Invoke-RestMethod -WebSession $script:SmokeSession -Uri "http://localhost:3000/api/orchestrator/v1/regions"
  $count = @($regions.regions | ForEach-Object { $_.positions } | ForEach-Object { $_ }).Count
  if ($count -ne 66) { throw "proxy retornou $count slots" }
}
Write-Host "Smoke test concluído: infraestrutura, healthchecks, seed e proxy estão operacionais."
