$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { throw "Docker Desktop não está disponível." }
& docker compose stop
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Host "Serviços interrompidos. Volumes persistentes foram preservados."
