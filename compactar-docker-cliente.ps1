# Compactação segura do Docker Desktop no PC cliente.
# Não usa prune e não remove containers, imagens, volumes, banco ou sessões.
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$logPath = Join-Path $env:TEMP 'nexoops-docker-cliente-compactacao.log'

function Log([string]$text) {
    $line = "$(Get-Date -Format o) $text"
    $line | Tee-Object -FilePath $logPath -Append
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]$identity
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Start-Process powershell.exe -Verb RunAs -ArgumentList @(
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`""
    ) | Out-Null
    exit 0
}

Write-Host 'NÃO feche esta janela durante a operação.' -ForegroundColor Yellow
Write-Host 'Nenhum volume, banco, sessão, container ou imagem será apagado.' -ForegroundColor Cyan
if ((Read-Host 'Digite COMPACTAR para continuar') -ne 'COMPACTAR') { exit 0 }

$candidates = @(
    (Join-Path $env:LOCALAPPDATA 'Docker\wsl\disk\docker_data.vhdx'),
    (Join-Path $env:LOCALAPPDATA 'Docker\wsl\data\ext4.vhdx')
)
$vhdx = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $vhdx) { throw 'VHDX do Docker Desktop não encontrado.' }

$before = (Get-Item -LiteralPath $vhdx).Length
Log ("VHDX=$vhdx; antes={0:N2} GB" -f ($before / 1GB))

try {
    try { docker desktop stop --force --timeout 60 | Out-Null } catch { Log "stop: $($_.Exception.Message)" }

    # O Desktop pode reaparecer sozinho; mantém somente processos do Docker encerrados.
    for ($round = 0; $round -lt 12; $round++) {
        Get-Process -Name 'Docker Desktop','com.docker.backend','com.docker.build','docker-agent' -ErrorAction SilentlyContinue |
            Stop-Process -Force -ErrorAction SilentlyContinue
        wsl --shutdown | Out-Null
        Start-Sleep -Seconds 2
        $running = Get-Process -Name 'Docker Desktop','com.docker.backend','com.docker.build','docker-agent' -ErrorAction SilentlyContinue
        if (-not $running) { break }
    }

    $stillRunning = Get-Process -Name 'Docker Desktop','com.docker.backend','com.docker.build','docker-agent' -ErrorAction SilentlyContinue
    if ($stillRunning) { throw 'Docker Desktop continuou em execução; compactação cancelada para proteger o VHDX.' }

    if (Get-Command Optimize-VHD -ErrorAction SilentlyContinue) {
        Log 'Executando Optimize-VHD -Mode Full.'
        Optimize-VHD -Path $vhdx -Mode Full -Verbose 4>&1 | Tee-Object -FilePath $logPath -Append
    }
    else {
        Log 'Optimize-VHD indisponível; usando DiskPart.'
        $commands = @(
            "select vdisk file=`"$vhdx`"",
            'attach vdisk readonly',
            'compact vdisk',
            'detach vdisk',
            'exit'
        ) -join [Environment]::NewLine
        $commands | & diskpart.exe 2>&1 | Tee-Object -FilePath $logPath -Append
        if ($LASTEXITCODE -ne 0) { throw "DiskPart terminou com código $LASTEXITCODE." }
    }

    $after = (Get-Item -LiteralPath $vhdx).Length
    $saved = $before - $after
    Log ("depois={0:N2} GB; liberado={1:N2} GB" -f ($after / 1GB), ($saved / 1GB))
    if ($after -gt $before) { throw 'O VHDX aumentou inesperadamente; nenhuma alteração destrutiva foi feita.' }
    if ($after -eq $before) {
        Log 'Nenhuma redução adicional: o VHDX já estava compactado.'
        Write-Host 'O VHDX já estava compactado; nenhum espaço adicional estava disponível.' -ForegroundColor Cyan
    }
}
finally {
    try { docker desktop start --timeout 120 | Out-Null } catch {
        Start-Process (Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe') | Out-Null
    }
}

$ready = $false
for ($i = 0; $i -lt 90; $i++) {
    try { docker info --format '{{.ServerVersion}}' | Out-Null; $ready = $true; break }
    catch { Start-Sleep -Seconds 2 }
}
if (-not $ready) {
    Log 'ATENÇÃO: Docker não respondeu no prazo; ele pode ainda estar iniciando.'
    Write-Host "Consulte o log: $logPath" -ForegroundColor Yellow
    exit 2
}

Write-Host "`nConcluído. Log: $logPath" -ForegroundColor Green
docker ps --format 'table {{.Names}}\t{{.Status}}'
