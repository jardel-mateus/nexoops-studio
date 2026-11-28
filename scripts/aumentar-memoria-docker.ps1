# Deixa o Docker (WSL 2) usar mais memória e processadores no PC do Nexo Ops.
# O Docker Desktop com WSL 2 não tem esse ajuste na tela: o limite fica no
# arquivo %USERPROFILE%\.wslconfig (por padrão o WSL usa só metade da RAM).
#
# Uso (PowerShell normal, no PC onde o Nexo Ops roda):
#   powershell -ExecutionPolicy Bypass -File .\aumentar-memoria-docker.ps1            -> calcula e aplica
#   powershell -ExecutionPolicy Bypass -File .\aumentar-memoria-docker.ps1 -Simular   -> só mostra o que faria
#   powershell -ExecutionPolicy Bypass -File .\aumentar-memoria-docker.ps1 -MemoriaGB 12
#   powershell -ExecutionPolicy Bypass -File .\aumentar-memoria-docker.ps1 -Desfazer
[CmdletBinding()]
param(
  [ValidateRange(2, 512)][int]$MemoriaGB,
  [switch]$Simular,
  [switch]$Desfazer
)

$ErrorActionPreference = "Stop"
$configPath = Join-Path $env:USERPROFILE ".wslconfig"
$dockerExe = @(
  (Join-Path $env:ProgramFiles "Docker\Docker\Docker Desktop.exe"),
  "D:\Program Files\Docker\Docker\Docker Desktop.exe"
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1

function Restart-Docker {
  Write-Host "Reiniciando o WSL/Docker para aplicar..." -ForegroundColor DarkCyan
  wsl --shutdown
  Start-Sleep -Seconds 5
  if ($dockerExe) {
    Get-Process "Docker Desktop" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 3
    Start-Process -FilePath $dockerExe
    Write-Host "Docker Desktop reaberto. Espere aparecer 'Engine running' e então abra o Nexo Ops." -ForegroundColor Green
  } else {
    Write-Host "Abra o Docker Desktop, espere 'Engine running' e então abra o Nexo Ops." -ForegroundColor Green
  }
}

if ($Desfazer) {
  $backup = Get-ChildItem -Path $env:USERPROFILE -Filter ".wslconfig.backup-*" -Force -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($backup) { Copy-Item -LiteralPath $backup.FullName -Destination $configPath -Force; Write-Host "Configuração anterior restaurada de $($backup.Name)." }
  elseif (Test-Path -LiteralPath $configPath) { Remove-Item -LiteralPath $configPath -Force; Write-Host "Arquivo .wslconfig removido (WSL volta ao padrão)." }
  else { Write-Host "Nada para desfazer."; exit 0 }
  Restart-Docker
  exit 0
}

$totalGB = [math]::Floor((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB)
$logical = [int](Get-CimInstance Win32_ComputerSystem).NumberOfLogicalProcessors
# Deixa ~4 GB (ou 25%) para o Windows e os outros programas.
$auto = [math]::Max(2, [math]::Min($totalGB - 4, [math]::Floor($totalGB * 0.75)))
$memory = if ($MemoriaGB) { $MemoriaGB } else { $auto }
if ($memory -gt ($totalGB - 2)) { throw "O PC tem $totalGB GB; deixe pelo menos 2 GB para o Windows (use até $($totalGB - 2) GB)." }
$processors = [math]::Max(2, $logical - 2)

Write-Host "PC: $totalGB GB de RAM, $logical processadores lógicos." -ForegroundColor Cyan
Write-Host "Docker vai poder usar: $memory GB de memória e $processors processadores." -ForegroundColor Cyan
if ($totalGB -le 8) { Write-Host "Atenção: com $totalGB GB o ganho é pequeno; o ideal é aumentar a RAM do PC." -ForegroundColor Yellow }

# Não reinicia o Docker no meio de um multi-envio.
$db = docker ps --format "{{.Names}}" 2>$null | Where-Object { $_ -match 'nexo.*postgres' } | Select-Object -First 1
if ($db) {
  $running = docker exec $db sh -c 'psql -tA -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT count(*) FROM \"MultiRegionCampaign\" WHERE status = '"'"'RUNNING'"'"'"' 2>$null
  if ($running -and [int]$running.Trim() -gt 0 -and -not $Simular) {
    throw "Há $($running.Trim()) multi-envio(s) rodando. Espere terminar (ou pause) e rode de novo."
  }
}

$content = "[wsl2]`r`nmemory=${memory}GB`r`nprocessors=$processors`r`n"
if ($Simular) {
  Write-Host "`n(simulação) O arquivo $configPath ficaria assim:" -ForegroundColor Yellow
  Write-Host $content
  exit 0
}

if (Test-Path -LiteralPath $configPath) {
  $backupPath = "$configPath.backup-$(Get-Date -Format yyyyMMdd-HHmmss)"
  Copy-Item -LiteralPath $configPath -Destination $backupPath
  Write-Host "Cópia da configuração anterior: $backupPath"
}
[IO.File]::WriteAllText($configPath, $content, [Text.Encoding]::ASCII)
Write-Host "Gravado: $configPath" -ForegroundColor Green
Write-Host "Feche o Nexo Ops agora (as contas do WhatsApp continuam salvas)." -ForegroundColor Yellow
Restart-Docker
