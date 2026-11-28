$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { Write-Host "Docker Desktop não está disponível."; exit 2 }
& docker compose ps
foreach ($check in @(@("Orchestrator", "http://localhost:3001/health/ready"), @("Dashboard", "http://localhost:3000/api/health"))) {
  try { $response = Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 -Uri $check[1]; Write-Host "$($check[0]): HTTP $($response.StatusCode)" } catch { Write-Host "$($check[0]): indisponível" }
}
