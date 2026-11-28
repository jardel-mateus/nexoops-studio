[CmdletBinding()]
param(
  [string]$Version = "1.0.4-final",
  [switch]$KeepStage
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
# Shell Electron e compose do instalador vêm desta cópia editável (desktop\ e
# deploy\). Do NexoOps-Desktop só se usa o node_modules do Electron.
$DesktopSource = Join-Path $Root "desktop"
$DeploySource = Join-Path $Root "deploy"
$DesktopModules = Join-Path (Split-Path -Parent $Root) "NexoOps-Desktop\desktop\node_modules"
$Stage = Join-Path $Root (".runtime\desktop-final-build-" + $Version)
$Release = Join-Path $Root ("dist-release\full-platform-" + $Version)
$StageDesktop = Join-Path $Stage "desktop"
$StageDeploy = Join-Path $Stage "deploy"
$StageImages = Join-Path $StageDeploy "images"
$SetupName = "NexoOps-Setup-$Version.exe"

function Assert-File([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { throw "Arquivo ausente: $Path" }
}

function Invoke-Checked([string]$Label, [scriptblock]$Action) {
  Write-Host "== $Label ==" -ForegroundColor Cyan
  & $Action
  if ($LASTEXITCODE -ne 0) { throw "$Label falhou com código $LASTEXITCODE." }
}

if ($Version -notmatch '^\d+\.\d+\.\d+([-.][0-9A-Za-z.-]+)?$') { throw "Versão inválida para o instalador: $Version" }
if (Test-Path -LiteralPath $Stage) { throw "Stage já existe; não será sobrescrito: $Stage" }
if (Test-Path -LiteralPath $Release) { throw "Release já existe; não será sobrescrita: $Release" }
Assert-File (Join-Path $DesktopSource "package.json")
Assert-File (Join-Path $DesktopSource "main.mjs")
Assert-File (Join-Path $DesktopSource "nexo.ico")
Assert-File (Join-Path $DesktopSource "preload.mjs")
Assert-File (Join-Path $DesktopSource "splash.html")
Assert-File (Join-Path $DesktopSource "whatsapp-web-security.mjs")
Assert-File (Join-Path $DeploySource "docker-compose.desktop.yml")
if (-not (Test-Path -LiteralPath (Join-Path $DesktopModules "electron") -PathType Container)) {
  $DesktopModules = $null
}

$Docker = Get-Command docker.exe -ErrorAction SilentlyContinue
if (-not $Docker) { throw "Docker não está disponível para empacotar as imagens atuais." }

try {
  New-Item -ItemType Directory -Force -Path $StageDesktop,$StageDeploy,$StageImages | Out-Null

  Write-Host "Copiando somente o shell Electron e o compose; nenhum banco/sessão do teste será incluído." -ForegroundColor DarkCyan
  foreach ($Name in @("main.mjs","preload.mjs","whatsapp-web-security.mjs","splash.html","nexo.ico","package.json")) {
    Copy-Item -LiteralPath (Join-Path $DesktopSource $Name) -Destination (Join-Path $StageDesktop $Name)
  }
  $MainPath = Join-Path $StageDesktop "main.mjs"
  $MainText = [IO.File]::ReadAllText($MainPath)
  $MainText = [regex]::Replace($MainText, 'const defaultImageVersion = "[^"]+"', ('const defaultImageVersion = "' + $Version + '"'), 1)
  if ($MainText -notmatch ('const defaultImageVersion = "' + [regex]::Escape($Version) + '"')) { throw "Não foi possível fixar a versão no shell Electron." }
  [IO.File]::WriteAllText($MainPath, $MainText, [Text.UTF8Encoding]::new($false))

  $PackagePath = Join-Path $StageDesktop "package.json"
  $Package = Get-Content -LiteralPath $PackagePath -Raw | ConvertFrom-Json
  $Package.version = $Version
  $Package.build.nsis.allowToChangeInstallationDirectory = $true
  $PackageJson = $Package | ConvertTo-Json -Depth 20
  [IO.File]::WriteAllText($PackagePath, $PackageJson, [Text.UTF8Encoding]::new($false))

  Copy-Item -LiteralPath (Join-Path $DeploySource "docker-compose.desktop.yml") -Destination (Join-Path $StageDeploy "docker-compose.desktop.yml")
  $ComposePath = Join-Path $StageDeploy "docker-compose.desktop.yml"
  $Compose = [IO.File]::ReadAllText($ComposePath)
  $Compose = $Compose -replace '1\.0\.3-full-r1', [regex]::Escape($Version).Replace('\','')
  if (-not $Compose.Contains(":-$Version}")) { throw "Compose não aponta para as imagens desta release." }
  [IO.File]::WriteAllText($ComposePath, $Compose, [Text.UTF8Encoding]::new($false))

  $BuildTimestamp = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ")
  $BuildCommit = "working-tree"
  try { $BuildCommit = (git -C $Root rev-parse HEAD).Trim() } catch { }

  Invoke-Checked "Imagem Orchestrator da cópia atual" {
    docker build --progress=plain --pull=false --tag "nexoops/orchestrator:$Version" --build-arg "NEXO_BUILD_VERSION=$Version" --build-arg "NEXO_BUILD_COMMIT=$BuildCommit" --build-arg "NEXO_BUILD_TIMESTAMP=$BuildTimestamp" --file (Join-Path $Root "orchestrator\Dockerfile") $Root
  }
  Invoke-Checked "Imagem Dashboard da cópia atual" {
    docker build --progress=plain --pull=false --tag "nexoops/dashboard:$Version" --build-arg "NEXO_BUILD_VERSION=$Version" --build-arg "NEXO_BUILD_COMMIT=$BuildCommit" --build-arg "NEXO_BUILD_TIMESTAMP=$BuildTimestamp" --file (Join-Path $Root "Dockerfile") $Root
  }

  $ImageNames = @("postgres:16-alpine","redis:7.4-alpine","nexoops/dashboard:$Version","nexoops/orchestrator:$Version")
  foreach ($Image in $ImageNames) { Invoke-Checked "Validando imagem $Image" { docker image inspect $Image *> $null } }
  $TarPath = Join-Path $StageImages "nexoops-images.tar"
  $GzipPath = Join-Path $StageImages "nexoops-images.tar.gz"
  Invoke-Checked "Empacotando runtime Docker limpo" { docker save --output $TarPath $ImageNames }
  $Input = [IO.File]::OpenRead($TarPath)
  $Output = [IO.File]::Create($GzipPath)
  $Gzip = [IO.Compression.GzipStream]::new($Output, [IO.Compression.CompressionMode]::Compress)
  try { $Input.CopyTo($Gzip) } finally { $Gzip.Dispose(); $Output.Dispose(); $Input.Dispose() }
  Remove-Item -LiteralPath $TarPath -Force

  $Manifest = [ordered]@{
    version = $Version
    source = "whats-editable-copy working tree"
    builtAt = $BuildTimestamp
    cleanInstall = $true
    includes = @("current dashboard", "current orchestrator", "PostgreSQL 16", "Redis 7", "Electron shell")
    excludes = @("PostgreSQL data", "Redis data", "WhatsApp sessions", "logs", "media")
    images = @($ImageNames)
  }
  $Manifest | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $StageDeploy "build-info.json") -Encoding utf8
  $ImageManifest = [ordered]@{ version=$Version; bundle="images/nexoops-images.tar.gz"; images=@($ImageNames) }
  $ImageManifest | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $StageImages "manifest.json") -Encoding utf8

  if ($DesktopModules) {
    New-Item -ItemType Junction -Path (Join-Path $StageDesktop "node_modules") -Target $DesktopModules | Out-Null
  } else {
    Invoke-Checked "Dependências isoladas do instalador" {
      npm install --prefix $StageDesktop --no-audit --no-fund
    }
  }
  Invoke-Checked "Instalador Windows" { npm --prefix $StageDesktop run build }
  $BuiltSetup = Join-Path $Stage "dist\$SetupName"
  Assert-File $BuiltSetup

  New-Item -ItemType Directory -Force -Path $Release | Out-Null
  Copy-Item -LiteralPath $BuiltSetup -Destination (Join-Path $Release $SetupName)
  $InstallNotes = @"
NEXO OPS $Version — INSTALAÇÃO LIMPA

1. Execute $SetupName.
2. Escolha qualquer pasta de instalação no assistente.
3. Abra o Nexo Ops pelo atalho criado.
4. O aplicativo cria banco, Redis, mídia, logs e sessões novos no primeiro uso.
5. Conecte cada WhatsApp pelo QR Code.

Este pacote contém o shell, Dashboard, Orchestrator e as imagens Docker da cópia atual.
Não contém o banco, sessões, contatos ou histórico do computador de desenvolvimento.
Docker Desktop/WSL pode ser instalado automaticamente pelo aplicativo quando necessário.
"@
  [IO.File]::WriteAllText((Join-Path $Release "INSTALACAO.txt"), $InstallNotes, [Text.UTF8Encoding]::new($false))
  $ReleaseManifest = [ordered]@{
    product = "Nexo Ops Desktop"
    version = $Version
    setup = $SetupName
    setupSha256 = (Get-FileHash -LiteralPath (Join-Path $Release $SetupName) -Algorithm SHA256).Hash.ToLowerInvariant()
    cleanInstall = $true
    source = "whats-editable-copy working tree"
    runtime = "embedded Docker images"
  }
  [IO.File]::WriteAllText((Join-Path $Release "release-manifest.json"), ($ReleaseManifest | ConvertTo-Json -Depth 8), [Text.UTF8Encoding]::new($false))
  $ChecksumLines = @(
    ((Get-FileHash -LiteralPath (Join-Path $Release $SetupName) -Algorithm SHA256).Hash.ToLowerInvariant() + "  " + $SetupName),
    ((Get-FileHash -LiteralPath (Join-Path $Release "INSTALACAO.txt") -Algorithm SHA256).Hash.ToLowerInvariant() + "  INSTALACAO.txt"),
    ((Get-FileHash -LiteralPath (Join-Path $Release "release-manifest.json") -Algorithm SHA256).Hash.ToLowerInvariant() + "  release-manifest.json")
  )
  [IO.File]::WriteAllLines((Join-Path $Release "SHA256SUMS.txt"), [string[]]$ChecksumLines, [Text.Encoding]::ASCII)
  Write-Host "Release criada em $Release" -ForegroundColor Green
  Write-Host ((Get-Item -LiteralPath (Join-Path $Release $SetupName)).FullName)
  Write-Host ((Get-Item -LiteralPath (Join-Path $Release $SetupName)).Length.ToString("N0") + " bytes")
}
finally {
  if (-not $KeepStage -and (Test-Path -LiteralPath $Stage)) { Remove-Item -LiteralPath $Stage -Recurse -Force }
}
