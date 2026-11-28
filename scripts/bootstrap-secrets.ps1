[CmdletBinding()]
param(
  [switch]$RotateSecrets
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$EnvPath = Join-Path $Root ".env"
$RuntimePath = Join-Path $Root ".runtime"

function New-RandomBase64([int]$Bytes) {
  $buffer = New-Object byte[] $Bytes
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($buffer) } finally { $rng.Dispose() }
  return [Convert]::ToBase64String($buffer)
}

function New-RandomPassword {
  $raw = (New-RandomBase64 30).Replace("+", "A").Replace("/", "B").Replace("=", "")
  return "Nexo-" + $raw.Substring(0, 24)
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
    $Password,
    $salt,
    $iterations,
    [System.Security.Cryptography.HashAlgorithmName]::SHA256
  )
  try { $hash = $deriver.GetBytes(32) } finally { $deriver.Dispose() }
  return "pbkdf2-sha256:${iterations}:" + [Convert]::ToBase64String($salt) + ":" + [Convert]::ToBase64String($hash)
}

if ((Test-Path -LiteralPath $EnvPath) -and -not $RotateSecrets) {
  Write-Host "Segredos existentes preservados em .env. Nenhuma chave foi regenerada."
  exit 0
}

if ((Test-Path -LiteralPath $EnvPath) -and $RotateSecrets) {
  throw "Rotação automática bloqueada: gere e migre chaves conscientemente. Rotacionar SESSION_ENCRYPTION_KEY invalida as credenciais Baileys existentes."
}

New-Item -ItemType Directory -Force -Path $RuntimePath | Out-Null
$adminPassword = New-RandomPassword
$adminPasswordPath = Join-Path $RuntimePath "initial-admin-password.txt"
$postgresPassword = New-RandomHex 32

$lines = @(
  "POSTGRES_DB=orchestrator",
  "POSTGRES_USER=orchestrator",
  # Hex avoids URL-reserved characters because Compose embeds this value in DATABASE_URL.
  "POSTGRES_PASSWORD=$postgresPassword",
  "DATABASE_URL=postgresql://orchestrator:$postgresPassword@postgres:5432/orchestrator?schema=public",
  "REDIS_URL=redis://redis:6379",
  "INTERNAL_API_URL=http://orchestrator:3001",
  "NEXT_PUBLIC_APP_URL=http://localhost:3000",
  "API_TOKEN=$(New-RandomBase64 48)",
  "SESSION_ENCRYPTION_KEY=$(New-RandomBase64 32)",
  "DASHBOARD_SESSION_SECRET=$(New-RandomBase64 48)",
  "DASHBOARD_ADMIN_PASSWORD_HASH=$(New-PasswordHash $adminPassword)",
  "LOG_LEVEL=info"
)

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllLines($EnvPath, $lines, $utf8NoBom)
[System.IO.File]::WriteAllText($adminPasswordPath, $adminPassword, $utf8NoBom)
Write-Host "Bootstrap seguro concluído. A senha inicial foi salva localmente em .runtime\initial-admin-password.txt."
Write-Host "Não publique .env, .runtime ou backups. A chave de sessão não será regenerada em execuções futuras."
