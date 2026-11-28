# Diagnóstico somente leitura. Não remove, move ou altera nenhum arquivo.
[CmdletBinding()]
param()

$ErrorActionPreference = 'SilentlyContinue'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$report = Join-Path ([Environment]::GetFolderPath('Desktop')) "NexoOps-Espaco-$stamp.txt"

function TreeSizeGB([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return 0 }
    $bytes = (Get-ChildItem -LiteralPath $Path -File -Recurse -Force -ErrorAction SilentlyContinue |
        Measure-Object -Property Length -Sum).Sum
    if (-not $bytes) { return 0 }
    return [math]::Round($bytes / 1GB, 2)
}

$lines = [System.Collections.Generic.List[string]]::new()
$c = Get-PSDrive -Name C
$lines.Add("NexoOps - diagnóstico somente leitura")
$lines.Add("Data: $(Get-Date -Format o)")
$lines.Add(("C: usado={0:N2} GB; livre={1:N2} GB" -f ($c.Used/1GB), ($c.Free/1GB)))
$lines.Add('')

$roots = @(
    "$env:USERPROFILE\Downloads",
    "$env:USERPROFILE\Desktop",
    "$env:USERPROFILE\Documents",
    "$env:USERPROFILE\Videos",
    "$env:USERPROFILE\AppData\Local\Temp",
    "$env:LOCALAPPDATA\Docker",
    'C:\ProgramData\NexoOps',
    'C:\Program Files\NexoOps',
    'C:\Users\Public\Downloads'
)

$lines.Add('TAMANHO POR LOCAL')
foreach ($root in $roots) {
    if (Test-Path -LiteralPath $root) {
        $lines.Add(("{0} = {1:N2} GB" -f $root, (TreeSizeGB $root)))
    }
}
$lines.Add('')
$lines.Add('MAIORES ARQUIVOS (locais seguros para análise; nenhum arquivo é apagado)')
$scanRoots = $roots | Where-Object { Test-Path -LiteralPath $_ }
$files = foreach ($root in $scanRoots) {
    Get-ChildItem -LiteralPath $root -File -Recurse -Force -ErrorAction SilentlyContinue |
        Select-Object FullName, Length, LastWriteTime
}
foreach ($file in ($files | Sort-Object Length -Descending | Select-Object -First 60)) {
    $lines.Add(("{0:N2} GB`t{1}`t{2}" -f ($file.Length/1GB), $file.LastWriteTime, $file.FullName))
}

$lines.Add('')
$lines.Add('DOCKER (somente consulta)')
try { $lines.Add((docker system df 2>&1 | Out-String).TrimEnd()) } catch { $lines.Add('Docker indisponível no momento.') }
$lines.Add('')
$lines.Add('NÃO APAGAR: C:\ProgramData\NexoOps\data, volumes Docker, sessões WhatsApp, PostgreSQL/Redis ou C:\Program Files\NexoOps.')

$lines | Set-Content -LiteralPath $report -Encoding UTF8
$lines | Select-Object -First 25
Write-Host "`nRelatório salvo em: $report" -ForegroundColor Green
