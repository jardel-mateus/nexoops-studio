param(
  [Parameter(Mandatory=$true)][string]$SourceRoot,
  [Parameter(Mandatory=$true)][string]$OutputFile,
  [Parameter(Mandatory=$true)][string]$PackageFolder
)
$ErrorActionPreference = 'Stop'
$source = [IO.Path]::GetFullPath($SourceRoot)
$output = [IO.Path]::GetFullPath($OutputFile)
$temporaryOutput = $output + '.partial'
if (!(Test-Path -LiteralPath $source -PathType Container)) { throw 'Diretório da mídia do hotfix não existe.' }
if ([string]::IsNullOrWhiteSpace($PackageFolder) -or $PackageFolder -match '[\\/:]' -or $PackageFolder -in @('.', '..')) {
  throw 'Nome da pasta raiz do pacote inválido.'
}
if (Test-Path -LiteralPath $output) { throw 'O destino ZIP já existe; nenhum arquivo foi sobrescrito.' }
if (Test-Path -LiteralPath $temporaryOutput) { throw 'Existe um ZIP parcial anterior; nenhum arquivo foi sobrescrito.' }
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
New-Item -ItemType Directory -Force -Path (Split-Path $output -Parent) | Out-Null
$file = [IO.File]::Open($temporaryOutput,[IO.FileMode]::CreateNew,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
$archive = New-Object System.IO.Compression.ZipArchive($file,[System.IO.Compression.ZipArchiveMode]::Create,$false)
try {
  $prefix = $source.TrimEnd('\') + '\'
  foreach ($item in Get-ChildItem -LiteralPath $source -File -Recurse) {
    $relative = $item.FullName.Substring($prefix.Length).Replace('\','/')
    $entry = $archive.CreateEntry(($PackageFolder + '/' + $relative),[System.IO.Compression.CompressionLevel]::NoCompression)
    $inputStream = [IO.File]::OpenRead($item.FullName)
    $outputStream = $entry.Open()
    try { $inputStream.CopyTo($outputStream,1048576) }
    finally { $outputStream.Dispose(); $inputStream.Dispose() }
  }
} finally {
  $archive.Dispose()
  $file.Dispose()
}
if (!(Test-Path -LiteralPath $temporaryOutput) -or (Get-Item -LiteralPath $temporaryOutput).Length -lt 100) {
  throw 'O ZIP final está vazio ou inválido.'
}
Move-Item -LiteralPath $temporaryOutput -Destination $output
Write-Host ('ZIP de campo criado: ' + $output)
