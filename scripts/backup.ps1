$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { throw "Docker Desktop não está disponível." }
$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$target = Join-Path $Root "backups\$timestamp"
New-Item -ItemType Directory -Force -Path $target | Out-Null
$variables = @{}
Get-Content -LiteralPath (Join-Path $Root ".env") | Where-Object { $_ -match "=" } | ForEach-Object { $parts = $_ -split "=", 2; $variables[$parts[0]] = $parts[1] }

& docker compose exec -T postgres pg_dump -U $variables.POSTGRES_USER $variables.POSTGRES_DB | Out-File -LiteralPath (Join-Path $target "postgres.sql") -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw "pg_dump falhou; backup interrompido." }
Copy-Item -LiteralPath (Join-Path $Root ".env") -Destination (Join-Path $target "configuration.private.env")
Set-Content -LiteralPath (Join-Path $target "README.txt") -Value "Backup privado criado em $timestamp. postgres.sql contém dados e credenciais Baileys cifradas; configuration.private.env contém a chave necessária para restaurá-las. Não publique este diretório." -Encoding utf8
Write-Host "Backup privado criado em $target"
