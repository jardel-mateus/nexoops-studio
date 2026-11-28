# Compacta o disco virtual do Docker Desktop sem apagar dados.
# Execute este arquivo como Administrador em uma janela do PowerShell.
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$logPath = Join-Path $env:TEMP 'nexoops-docker-compactacao.log'

function Write-Log {
    param([string]$Message)
    $line = "$(Get-Date -Format o) $Message"
    $line | Tee-Object -FilePath $logPath -Append
}

# Eleva automaticamente; nenhuma operação é feita antes da elevação.
$principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    $self = $PSCommandPath
    Start-Process powershell.exe -Verb RunAs -ArgumentList @(
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$self`""
    ) | Out-Null
    exit 0
}

Write-Log 'Início da compactação segura do Docker Desktop.'
Write-Host ''
Write-Host 'Isto NÃO apaga imagens, containers, volumes, banco ou sessões.' -ForegroundColor Cyan
Write-Host 'O Docker Desktop será parado por alguns minutos e iniciado novamente.' -ForegroundColor Yellow
$answer = Read-Host 'Digite COMPACTAR para continuar'
if ($answer -ne 'COMPACTAR') {
    Write-Log 'Cancelado pelo operador.'
    exit 0
}

$vhdxCandidates = @(
    (Join-Path $env:LOCALAPPDATA 'Docker\wsl\disk\docker_data.vhdx'),
    (Join-Path $env:LOCALAPPDATA 'Docker\wsl\data\ext4.vhdx')
)
$vhdx = $vhdxCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $vhdx) {
    throw 'Não encontrei o disco virtual do Docker Desktop.'
}

$before = (Get-Item -LiteralPath $vhdx).Length
Write-Log ("VHDX encontrado: {0}; tamanho inicial: {1:N2} GB" -f $vhdx, ($before / 1GB))

try {
    # Parada normal e forçada apenas dos processos do Docker Desktop.
    try { docker desktop stop --force --timeout 60 | Out-Null } catch { Write-Log "docker desktop stop: $($_.Exception.Message)" }
    Get-Process -Name 'Docker Desktop','com.docker.backend','com.docker.build','docker-agent' -ErrorAction SilentlyContinue |
        Stop-Process -Force -ErrorAction SilentlyContinue
    wsl --shutdown | Out-Null
    Start-Sleep -Seconds 5

    if (Get-Command Optimize-VHD -ErrorAction SilentlyContinue) {
        Write-Log 'Usando Optimize-VHD -Mode Full.'
        Optimize-VHD -Path $vhdx -Mode Full -Verbose 4>&1 | Tee-Object -FilePath $logPath -Append
    }
    else {
        Write-Log 'Optimize-VHD não disponível; usando DiskPart.'
        $diskPartCommands = @(
            "select vdisk file=`"$vhdx`"",
            'attach vdisk readonly',
            'compact vdisk',
            'detach vdisk',
            'exit'
        ) -join [Environment]::NewLine
        $diskPartCommands | & diskpart.exe 2>&1 | Tee-Object -FilePath $logPath -Append
        if ($LASTEXITCODE -ne 0) {
            throw "DiskPart terminou com código $LASTEXITCODE."
        }
    }

    $after = (Get-Item -LiteralPath $vhdx).Length
    $saved = $before - $after
    Write-Log ("Tamanho final: {0:N2} GB; liberado fisicamente: {1:N2} GB" -f ($after / 1GB), ($saved / 1GB))
}
finally {
    # Mesmo em caso de falha, tenta deixar o Docker disponível novamente.
    try { docker desktop start --timeout 120 | Out-Null } catch {
        Start-Process (Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe') | Out-Null
    }
}

# Aguarda o daemon e confirma que a instalação voltou sem alterar o conteúdo.
$ready = $false
for ($i = 0; $i -lt 60; $i++) {
    try {
        docker info --format '{{.ServerVersion}}' | Out-Null
        $ready = $true
        break
    } catch {
        Start-Sleep -Seconds 2
    }
}

if ($ready) {
    Write-Log 'Docker Engine online novamente.'
    docker ps --format 'table {{.Names}}\t{{.Status}}'
    docker system df
    Write-Host "`nConcluído. Log: $logPath" -ForegroundColor Green
}
else {
    Write-Log 'ATENÇÃO: Docker não respondeu dentro do tempo de espera.'
    Write-Host "Docker ainda está iniciando. Consulte: $logPath" -ForegroundColor Yellow
    exit 2
}
