[CmdletBinding()]
param(
  [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root
& (Join-Path $PSScriptRoot "bootstrap-secrets.ps1")

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  Write-Host "Docker Desktop não está instalado. Execute .\scripts\install.ps1 para orientação assistida."
  exit 2
}
& docker compose version | Out-Null

Write-Host "Construindo e iniciando PostgreSQL, Redis, orquestrador e dashboard..."
& docker compose up -d --build
if ($LASTEXITCODE -ne 0) { throw "Docker Compose não conseguiu iniciar os serviços." }

function Wait-Http([string]$Url, [string]$Name) {
  for ($attempt = 1; $attempt -le 60; $attempt += 1) {
    try {
      $response = Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 -Uri $Url
      if ($response.StatusCode -ge 200 -and $response.StatusCode -lt 300) {
        Write-Host "$Name`: OK"
        return
      }
    } catch { }
    Start-Sleep -Seconds 2
  }
  throw "$Name não respondeu em 120 segundos. Execute status.bat e consulte os logs com docker compose logs."
}

Wait-Http "http://localhost:3001/health/ready" "Orchestrator"
Wait-Http "http://localhost:3000/api/health" "Dashboard"
& (Join-Path $PSScriptRoot "smoke-test.ps1")
if ($LASTEXITCODE -ne 0) { throw "Smoke test operacional falhou." }
Write-Host "Sistema disponível: http://localhost:3000"
if (-not $NoBrowser) { Start-Process "http://localhost:3000" }
