[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'Medium')]
param(
    [switch]$ConfirmCleanup,
    [switch]$RemoveInstall
)

$ErrorActionPreference = 'Stop'

if (-not $ConfirmCleanup -and -not $WhatIfPreference) {
    throw 'Limpeza não executada. Rode novamente com -ConfirmCleanup. Use -WhatIf para simular.'
}

function Invoke-Docker {
    param([Parameter(Mandatory)][string[]]$Arguments)
    $output = & docker @Arguments 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw "Docker falhou: docker $($Arguments -join ' ')`n$($output -join [Environment]::NewLine)"
    }
    return @($output)
}

function Move-ToBackup {
    param([Parameter(Mandatory)][string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return }
    $leaf = Split-Path -Leaf $Path
    $destination = Join-Path $script:BackupRoot $leaf
    $suffix = 1
    while (Test-Path -LiteralPath $destination) {
        $destination = Join-Path $script:BackupRoot ("{0}-{1}" -f $leaf, $suffix)
        $suffix++
    }
    if ($PSCmdlet.ShouldProcess($Path, "mover para $destination")) {
        Move-Item -LiteralPath $Path -Destination $destination
        Write-Host "Backup criado: $destination"
    }
}

Write-Host 'Nexo Ops - limpeza somente do desktop'
Write-Host 'O ambiente nexo-editable-test-* será preservado.'

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    throw 'Docker CLI não encontrado. Abra o Docker Desktop e tente novamente.'
}

$script:BackupRoot = Join-Path $env:PUBLIC ("NexoOps-cleanup-backup-{0}" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
if ($PSCmdlet.ShouldProcess($script:BackupRoot, 'criar pasta de backup')) {
    New-Item -ItemType Directory -Path $script:BackupRoot -Force | Out-Null
}

# Fecha somente o aplicativo desktop, se estiver aberto.
Get-Process -Name 'NexoOps' -ErrorAction SilentlyContinue | ForEach-Object {
    if ($PSCmdlet.ShouldProcess("NexoOps PID $($_.Id)", 'encerrar')) {
        Stop-Process -Id $_.Id -Force
    }
}

# Derruba apenas o projeto Compose desktop. O projeto de teste não é referenciado.
$desktopContainers = @(Invoke-Docker @('ps', '-a', '--filter', 'label=com.docker.compose.project=nexo-desktop', '--format', '{{.Names}}'))
if ($desktopContainers.Count -gt 0) {
    $composeCandidates = @(
        'C:\Program Files\NexoOps\resources\deploy\docker-compose.desktop.yml',
        'D:\Program Files\NexoOps\resources\deploy\docker-compose.desktop.yml'
    ) | Where-Object { Test-Path -LiteralPath $_ }

    if ($composeCandidates.Count -gt 0) {
        $composeFile = $composeCandidates[0]
        if ($PSCmdlet.ShouldProcess('projeto nexo-desktop', 'parar e remover containers e rede')) {
            & docker compose -p nexo-desktop -f $composeFile down --remove-orphans 2>&1 | Out-Host
            if ($LASTEXITCODE -ne 0) { throw 'Não foi possível parar o projeto nexo-desktop.' }
        }
    } else {
        $names = $desktopContainers -join ' '
        if ($PSCmdlet.ShouldProcess($names, 'parar e remover containers desktop')) {
            $removeArguments = @('rm', '-f') + $desktopContainers
            Invoke-Docker -Arguments $removeArguments | Out-Host
        }
    }
} else {
    Write-Host 'Nenhum container do projeto nexo-desktop encontrado.'
}

# Remove somente volumes identificados como pertencentes ao desktop; volumes de teste ficam intactos.
$desktopVolumes = @(Invoke-Docker @('volume', 'ls', '-q', '--filter', 'label=com.docker.compose.project=nexo-desktop')) |
    Where-Object { $_ -and $_ -notmatch 'editable-test|test' }
$knownDesktopVolumes = @('nexo-desktop-postgres-data', 'nexo-desktop-redis-data')
$desktopVolumes = @($desktopVolumes + $knownDesktopVolumes | Sort-Object -Unique)
foreach ($volume in $desktopVolumes) {
    $exists = (& docker volume inspect $volume 2>$null)
    if ($LASTEXITCODE -eq 0 -and $PSCmdlet.ShouldProcess($volume, 'remover volume de dados do desktop')) {
        Invoke-Docker @('volume', 'rm', $volume) | Out-Host
    }
}

# Move dados/configuração para backup, em vez de apagar definitivamente.
$programDataRoot = Join-Path $env:ProgramData 'NexoOps'
$dataFromEnv = $null
$envFiles = @(
    (Join-Path $programDataRoot 'config\.env'),
    'C:\ProgramData\NexoOps\config\.env',
    'D:\ProgramData\NexoOps\config\.env'
) | Where-Object { Test-Path -LiteralPath $_ }
foreach ($envFile in $envFiles) {
    $line = Get-Content -LiteralPath $envFile | Where-Object { $_ -match '^NEXO_DESKTOP_DATA_DIR=' } | Select-Object -First 1
    if ($line) { $dataFromEnv = ($line -replace '^NEXO_DESKTOP_DATA_DIR=', '').Trim(); break }
}

$pathsToBackup = @(
    $programDataRoot,
    $dataFromEnv,
    (Join-Path $env:APPDATA 'nexo-ops-desktop'),
    (Join-Path $env:LOCALAPPDATA 'nexo-ops-desktop')
) | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Sort-Object -Unique
foreach ($path in $pathsToBackup) { Move-ToBackup -Path $path }

if ($RemoveInstall) {
    foreach ($installPath in @('C:\Program Files\NexoOps', 'D:\Program Files\NexoOps')) {
        if (Test-Path -LiteralPath $installPath) {
            Move-ToBackup -Path $installPath
        }
    }
}

Write-Host ''
Write-Host 'Limpeza concluída. O ambiente de teste não foi alterado.'
Write-Host "Backup recuperável em: $script:BackupRoot"
Write-Host 'Agora instale a versão nova e conecte os WhatsApps novamente.'
