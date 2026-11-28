$ErrorActionPreference = "Stop"
$imageDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$part1 = Join-Path $imageDir "nexoops-images.tar.gz.part1"
$part2 = Join-Path $imageDir "nexoops-images.tar.gz.part2"
$bundle = Join-Path $imageDir "nexoops-images.tar.gz"
if (-not [IO.File]::Exists($part1)) { throw "A parte 1 do runtime não está instalada." }
if (-not [IO.File]::Exists($part2)) { throw "A parte 2 do runtime não está instalada." }
$buffer = New-Object byte[] 4194304
$out = [IO.File]::Create($bundle)
try {
  foreach ($part in @($part1, $part2)) {
    $input = [IO.File]::OpenRead($part)
    try {
      while (($read = $input.Read($buffer, 0, $buffer.Length)) -gt 0) {
        $out.Write($buffer, 0, $read)
      }
    } finally {
      $input.Dispose()
    }
  }
} finally {
  $out.Dispose()
}
$header = New-Object byte[] 2
$check = [IO.File]::OpenRead($bundle)
try { [void]$check.Read($header, 0, 2) } finally { $check.Dispose() }
if ($header[0] -ne 0x1f -or $header[1] -ne 0x8b) { throw "O bundle recomposto não é um gzip válido." }
[IO.File]::Delete($part1)
[IO.File]::Delete($part2)
[IO.File]::Delete($MyInvocation.MyCommand.Path)
Write-Output "Runtime bundle instalado: $bundle"
