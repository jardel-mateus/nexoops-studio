[CmdletBinding()]
param(
  [switch]$NoBrowser,
  [switch]$Rebuild,
  [switch]$Stop
)

# Sobe o stack isolado do Nexo Studio (docker-compose.studio.yml).
# Nunca usa .env.test nem os volumes/containers dos outros stacks Nexo.

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root
$EnvPath = Join-Path $Root ".env.studio"
$RuntimePath = Join-Path $Root ".runtime"
$PasswordPath = Join-Path $RuntimePath "studio-admin-password.txt"
$Url = "http://localhost:35100"

function New-RandomBytes([int]$Bytes) {
  $buffer = New-Object byte[] $Bytes
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($buffer) } finally { $rng.Dispose() }
  return ,$buffer
}
function New-RandomBase64([int]$Bytes) { [Convert]::ToBase64String((New-RandomBytes $Bytes)) }
function New-RandomHex([int]$Bytes) { ([BitConverter]::ToString((New-RandomBytes $Bytes))).Replace("-", "").ToLowerInvariant() }

function New-PasswordHash([string]$Password) {
  $iterations = 310000
  $salt = New-RandomBytes 16
  $deriver = New-Object System.Security.Cryptography.Rfc2898DeriveBytes(
    $Password, $salt, $iterations, [System.Security.Cryptography.HashAlgorithmName]::SHA256
  )
  try { $hash = $deriver.GetBytes(32) } finally { $deriver.Dispose() }
  return "pbkdf2-sha256:${iterations}:" + [Convert]::ToBase64String($salt) + ":" + [Convert]::ToBase64String($hash)
}

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { throw "Docker Desktop não está disponível." }
$compose = @("compose", "--env-file", ".env.studio", "-f", "docker-compose.studio.yml")
# Placa NVIDIA presente: a IA local (Ollama) usa a GPU.
if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) {
  $compose += @("-f", "docker-compose.studio.gpu.yml")
  Write-Host "Placa NVIDIA encontrada: a IA vai usar a GPU."
}
$compose += @("-p", "nexo-studio")

if ($Stop) {
  & docker @compose stop
  Write-Host "Nexo Studio parado (dados preservados)."
  return
}

if (-not (Test-Path -LiteralPath $EnvPath)) {
  New-Item -ItemType Directory -Force -Path $RuntimePath | Out-Null
  $adminPassword = "Studio-" + (New-RandomBase64 24).Replace("+", "A").Replace("/", "B").Replace("=", "").Substring(0, 20)
  $lines = @(
    "POSTGRES_DB=orchestrator",
    "POSTGRES_USER=orchestrator",
    "POSTGRES_PASSWORD=$(New-RandomHex 32)",
    "API_TOKEN=$(New-RandomBase64 48)",
    "SESSION_ENCRYPTION_KEY=$(New-RandomBase64 32)",
    "DASHBOARD_SESSION_SECRET=$(New-RandomBase64 48)",
    "DASHBOARD_ADMIN_PASSWORD_HASH=$(New-PasswordHash $adminPassword)",
    "NEXT_PUBLIC_APP_URL=$Url",
    "NEXT_PUBLIC_AI_FEATURE_ENABLED=false",
    "LOG_LEVEL=info"
  )
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllLines($EnvPath, $lines, $utf8NoBom)
  [System.IO.File]::WriteAllText($PasswordPath, $adminPassword, $utf8NoBom)
  Write-Host "Ambiente do Studio criado. Senha do painel: $PasswordPath"
}

if ($Rebuild) { & docker @compose build --no-cache }
Write-Host "Iniciando o Nexo Studio em $Url ..."
& docker @compose up -d --build
if ($LASTEXITCODE -ne 0) { throw "Docker Compose não conseguiu iniciar o Nexo Studio." }

for ($attempt = 1; $attempt -le 90; $attempt += 1) {
  try {
    $response = Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 -Uri "$Url/api/health"
    if ($response.StatusCode -ge 200 -and $response.StatusCode -lt 300) {
      Write-Host "Nexo Studio disponível em $Url"
      if (-not $NoBrowser) { Start-Process $Url }
      return
    }
  } catch { }
  Start-Sleep -Seconds 2
}
throw "Nexo Studio não respondeu. Logs: docker compose --env-file .env.studio -f docker-compose.studio.yml -p nexo-studio logs --tail 200"
