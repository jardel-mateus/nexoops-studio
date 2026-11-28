[CmdletBinding()]
param(
  [switch]$InstallDocker
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
& (Join-Path $PSScriptRoot "bootstrap-secrets.ps1")

if (Get-Command docker -ErrorAction SilentlyContinue) {
  & docker --version
  & docker compose version
  Write-Host "Docker disponível. Execute start.bat para iniciar o sistema."
  exit 0
}

Write-Host "Docker Desktop não foi encontrado. O ambiente local requer Docker para executar PostgreSQL e Redis isolados."
if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
  Write-Host "Winget também não foi encontrado. Instale Docker Desktop manualmente e execute start.bat novamente."
  exit 2
}

Write-Host "Winget disponível. Para instalar Docker Desktop, abra PowerShell como Administrador e execute:"
Write-Host "  .\scripts\install.ps1 -InstallDocker"
if (-not $InstallDocker) { exit 2 }

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw "A instalação do Docker Desktop precisa ser executada em PowerShell como Administrador. Nenhuma instalação foi iniciada."
}

& winget install --id Docker.DockerDesktop --exact --accept-package-agreements --accept-source-agreements
if ($LASTEXITCODE -ne 0) { throw "Winget não conseguiu instalar Docker Desktop (código $LASTEXITCODE)." }
Write-Host "Docker Desktop foi solicitado. Reinicie o Windows se o instalador pedir e depois execute start.bat."
