[CmdletBinding()]
param(
  [switch]$NoBrowser,
  [switch]$Rebuild
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root
$EnvPath = Join-Path $Root ".env.test"
$RuntimePath = Join-Path $Root ".runtime"
$PasswordPath = Join-Path $RuntimePath "editable-test-admin-password.txt"

function New-RandomBase64([int]$Bytes) {
  $buffer = New-Object byte[] $Bytes
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($buffer) } finally { $rng.Dispose() }
  return [Convert]::ToBase64String($buffer)
}

function New-RandomHex([int]$Bytes) {
  $buffer = New-Object byte[] $Bytes
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($buffer) } finally { $rng.Dispose() }
  return ([BitConverter]::ToString($buffer)).Replace("-", "").ToLowerInvariant()
}

function New-PasswordHash([string]$Password) {
  $iterations = 310000
  $salt = New-Object byte[] 16
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($salt) } finally { $rng.Dispose() }
  $deriver = New-Object System.Security.Cryptography.Rfc2898DeriveBytes(
    $Password, $salt, $iterations, [System.Security.Cryptography.HashAlgorithmName]::SHA256
  )
  try { $hash = $deriver.GetBytes(32) } finally { $deriver.Dispose() }
  return "pbkdf2-sha256:${iterations}:" + [Convert]::ToBase64String($salt) + ":" + [Convert]::ToBase64String($hash)
}

if (-not (Test-Path -LiteralPath $EnvPath)) {
  New-Item -ItemType Directory -Force -Path $RuntimePath | Out-Null
  $adminPassword = "Nexo-Test-" + (New-RandomBase64 24).Replace("+", "A").Replace("/", "B").Replace("=", "").Substring(0, 20)
  $lines = @(
    "POSTGRES_DB=orchestrator",
    "POSTGRES_USER=orchestrator",
    "POSTGRES_PASSWORD=$(New-RandomHex 32)",
    "API_TOKEN=$(New-RandomBase64 48)",
    "SESSION_ENCRYPTION_KEY=$(New-RandomBase64 32)",
    "DASHBOARD_SESSION_SECRET=$(New-RandomBase64 48)",
    "DASHBOARD_ADMIN_PASSWORD_HASH=$(New-PasswordHash $adminPassword)",
    "NEXT_PUBLIC_APP_URL=http://localhost:33100",
    "NEXT_PUBLIC_AI_FEATURE_ENABLED=false",
    "LOG_LEVEL=info"
  )
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllLines($EnvPath, $lines, $utf8NoBom)
  [System.IO.File]::WriteAllText($PasswordPath, $adminPassword, $utf8NoBom)
  Write-Host "Ambiente de teste criado. Senha do painel: $PasswordPath"
}

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { throw "Docker Desktop não está disponível." }
$compose = @("compose", "--env-file", ".env.test", "-f", "docker-compose.editable-test.yml", "-p", "nexo-editable-test")
if ($Rebuild) { & docker @compose build --no-cache }
Write-Host "Iniciando a cópia editável em http://localhost:33100 ..."
& docker @compose up -d --build
if ($LASTEXITCODE -ne 0) { throw "Docker Compose não conseguiu iniciar a cópia editável." }

function Wait-Http([string]$Url, [string]$Name) {
  for ($attempt = 1; $attempt -le 90; $attempt += 1) {
    try {
      $response = Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 -Uri $Url
      if ($response.StatusCode -ge 200 -and $response.StatusCode -lt 300) { Write-Host "$Name`: OK"; return }
    } catch { }
    Start-Sleep -Seconds 2
  }
  throw "$Name não respondeu. Consulte: docker compose --env-file .env.test -f docker-compose.editable-test.yml -p nexo-editable-test logs --tail 200"
}

# The test orchestrator uses host networking and is intentionally not exposed
# as a second browser port. The dashboard health endpoint proxies the same
# readiness dependency and is the stable check for this isolated stack.
Wait-Http "http://localhost:33100/api/health" "Orchestrator/dashboard de teste"
Write-Host "Plataforma editável disponível em http://localhost:33100"
if (-not $NoBrowser) { Start-Process "http://localhost:33100" }
