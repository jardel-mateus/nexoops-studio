[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$PayloadZip,
  [switch]$SelfTest,
  [string]$InstallDir = "",
  [string]$ProgramDataDir = ""
)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
Add-Type -AssemblyName System.IO.Compression.FileSystem
$Version = "1.0.2-final-contact-account-isolation"
$BaseOrchestrator = "nexoops/orchestrator:1.0.2-final"
$BaseOrchestratorId = "sha256:d988baa77934ee2"
$BaseDashboardId = "sha256:f7dbc821ff19b"
$stage = Join-Path ([IO.Path]::GetTempPath()) ("nexo-contact-account-isolation-" + [guid]::NewGuid().ToString("N"))
$payload = Join-Path $stage "payload"
$log = Join-Path ([IO.Path]::GetTempPath()) "nexoops-final-contact-account-isolation.log"
function Log([string]$Message) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f [DateTime]::UtcNow.ToString("o"), $Message) -Encoding UTF8 }
function Hash([string]$Path) { $a=[Security.Cryptography.SHA256]::Create(); $s=[IO.File]::OpenRead($Path); try { return ([BitConverter]::ToString($a.ComputeHash($s))).Replace('-', '').ToLowerInvariant() } finally { $s.Dispose(); $a.Dispose() } }
function Docker([string]$DockerPath, [string[]]$Arguments) {
  Log ("DOCKER " + ($Arguments -join " "))
  $psi = [Diagnostics.ProcessStartInfo]::new(); $psi.FileName=$DockerPath; $psi.UseShellExecute=$false; $psi.CreateNoWindow=$true; $psi.RedirectStandardOutput=$true; $psi.RedirectStandardError=$true
  $psi.Arguments = (($Arguments | ForEach-Object { '"' + ([string]$_).Replace('"','\"') + '"' }) -join ' ')
  $p=[Diagnostics.Process]::new(); $p.StartInfo=$psi; if(-not $p.Start()){ throw "Não foi possível iniciar o Docker CLI." }; $out=$p.StandardOutput.ReadToEndAsync(); $err=$p.StandardError.ReadToEndAsync(); $p.WaitForExit(); $text=(($out.Result+[Environment]::NewLine+$err.Result).Trim()); $code=$p.ExitCode; $p.Dispose(); if($code -ne 0){ throw $text }; return $text
}
function Find-Docker {
  $cmd=Get-Command docker.exe -CommandType Application -ErrorAction SilentlyContinue; if($cmd){return $cmd.Source}
  foreach($root in @($env:ProgramW6432,$env:ProgramFiles,[Environment]::GetEnvironmentVariable("ProgramFiles(x86)"))){ if($root){$p=Join-Path $root "Docker\Docker\resources\bin\docker.exe"; if(Test-Path $p -PathType Leaf){return [IO.Path]::GetFullPath($p)}} }
  throw "Docker não está disponível."
}
function Find-InstallDir {
  $candidates=@($InstallDir,(Join-Path $env:ProgramW6432 "NexoOps"),(Join-Path $env:ProgramFiles "NexoOps"),(Join-Path $env:ProgramFiles "Nexo Ops"))
  $found=$candidates | Where-Object {$_ -and (Test-Path (Join-Path $_ "resources\deploy\docker-compose.desktop.yml"))} | Select-Object -Unique -First 1
  if(!$found){throw "Instalação Nexo Ops não encontrada."}; return [IO.Path]::GetFullPath($found)
}
function Find-ProgramData { if($ProgramDataDir){return [IO.Path]::GetFullPath($ProgramDataDir)}; foreach($name in @("NexoOps","Nexo Ops")){ $p=Join-Path $env:ProgramData $name; if(Test-Path (Join-Path $p "config\.env")){return [IO.Path]::GetFullPath($p)} }; throw "Dados persistentes Nexo Ops não encontrados." }
function Assert-Payload {
  $manifestPath=Join-Path $payload "final-contact-account-isolation-manifest.json"; if(!(Test-Path $manifestPath)){throw "Manifesto do delta ausente."}; $m=Get-Content $manifestPath -Raw|ConvertFrom-Json
  if($m.version -ne $Version -or $m.baseOrchestrator -ne $BaseOrchestrator){throw "Base incompatível; o delta foi recusado."}
  if($m.includesPostgres -or $m.includesRedis -or $m.includesAppAsar -or $m.includesDashboard){throw "Payload contém componente proibido."}
  $expected="orchestrator-context.zip"; $actual=@($m.files.PSObject.Properties.Name); if($actual.Count -ne 1 -or $actual[0] -ne $expected){throw "Payload incompleto."}
  foreach($item in $m.files.PSObject.Properties){$p=Join-Path $payload $item.Name; if(!(Test-Path $p -PathType Leaf)){throw "Arquivo ausente: $($item.Name)"}; if((Hash $p) -ne [string]$item.Value.sha256){throw "Hash inválido: $($item.Name)"}}
}
function Assert-GoldenRuntime([string]$DockerPath,[string]$EnvPath,[string]$ComposePath) {
  $configLine=[string](@(Get-Content -LiteralPath $EnvPath -ErrorAction Stop | Where-Object {$_ -match '^NEXOOPS_IMAGE_VERSION='} | Select-Object -First 1))
  $configuredValue=if($configLine){$configLine.Substring('NEXOOPS_IMAGE_VERSION='.Length)}else{$null}
  if($configuredValue -ne '1.0.2-final') { throw "Instalação incompatível: NEXOOPS_IMAGE_VERSION=$configuredValue; esperado 1.0.2. Nenhuma alteração foi feita." }
  $orchestrator=(Docker $DockerPath @("compose","--project-name","nexo-desktop","--env-file",$EnvPath,"-f",$ComposePath,"ps","-q","orchestrator")).Trim()
  if($orchestrator) { $actual=(Docker $DockerPath @("inspect","--format","{{.Image}}",$orchestrator)).Trim(); if(!$actual.StartsWith($BaseOrchestratorId,[StringComparison]::OrdinalIgnoreCase)){throw "Orchestrator atual incompatível: $actual; esperado $BaseOrchestratorId. Nenhuma alteração foi feita."} }
  $dashboard=(Docker $DockerPath @("compose","--project-name","nexo-desktop","--env-file",$EnvPath,"-f",$ComposePath,"ps","-q","dashboard")).Trim()
  if($dashboard) { $actual=(Docker $DockerPath @("inspect","--format","{{.Image}}",$dashboard)).Trim(); if(!$actual.StartsWith($BaseDashboardId,[StringComparison]::OrdinalIgnoreCase)){throw "Dashboard atual incompatível: $actual; esperado $BaseDashboardId. Nenhuma alteração foi feita."} }
  $composeText=Get-Content -LiteralPath $ComposePath -Raw
  $old='image: nexoops/orchestrator:' + '$' + '{NEXOOPS_IMAGE_VERSION:-1.0.2}'
  if(([regex]::Matches($composeText,[regex]::Escape($old))).Count -ne 1){throw "Compose não corresponde à Golden baseline. Nenhuma alteração foi feita."}
}
function Wait-Healthy([string]$DockerPath,[string]$EnvPath,[string]$ComposePath) {
  $deadline=(Get-Date).AddMinutes(4); do { try { $id=(Docker $DockerPath @("compose","--project-name","nexo-desktop","--env-file",$EnvPath,"-f",$ComposePath,"ps","-q","orchestrator")).Trim(); if($id){$state=(Docker $DockerPath @("inspect","--format","{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}",$id)).Trim(); if($state -eq "healthy"){return}} } catch {}; Start-Sleep 5 } while((Get-Date)-lt $deadline); throw "Orchestrator não ficou saudável após o delta."
}
$target="";$data="";$envPath="";$compose="";$backup="";$mutated=$false
try {
  New-Item -ItemType Directory -Force -Path $stage|Out-Null; Expand-Archive -LiteralPath $PayloadZip -DestinationPath $payload -Force; Assert-Payload
  if($SelfTest){Log "SELFTEST PASS"; exit 0}
  $target=Find-InstallDir; $data=Find-ProgramData; $envPath=Join-Path $data "config\.env"; $compose=Join-Path $target "resources\deploy\docker-compose.desktop.yml"; if(!(Test-Path $envPath)){throw "Configuração persistente ausente."}
  $docker=Find-Docker; if((Docker $docker @("info","--format","{{.OSType}}")).Trim() -ne "linux"){throw "Docker Engine Linux não está pronto."}; $base=(Docker $docker @("image","inspect",$BaseOrchestrator,"--format","{{.Id}}")).Trim(); if(!$base.StartsWith($BaseOrchestratorId,[StringComparison]::OrdinalIgnoreCase)){throw "Imagem base incompatível: $base. Nenhuma alteração foi feita."}; Assert-GoldenRuntime $docker $envPath $compose
  $drive=([IO.Path]::GetPathRoot($data)).Substring(0,1); $free=(Get-PSDrive -Name $drive).Free; $required=((Get-Item $PayloadZip).Length*3)+512MB; if($free -lt $required){throw "Espaço livre insuficiente no disco de dados."}
  $backup=Join-Path $data ("backups\final-contact-account-isolation-"+(Get-Date -Format "yyyyMMdd-HHmmss")); New-Item -ItemType Directory -Force -Path $backup|Out-Null; Copy-Item $envPath (Join-Path $backup "env") -Force; Copy-Item $compose (Join-Path $backup "compose") -Force
  $running=Get-Process -Name NexoOps -ErrorAction SilentlyContinue; if($running){$running|Stop-Process -Force;Start-Sleep -Milliseconds 800}; $mutated=$true
  $updateRoot=Join-Path $data "updates\Final-Contact-Account-Isolation"; $orch=Join-Path $updateRoot "orchestrator"; if(Test-Path $orch){Remove-Item $orch -Recurse -Force}; New-Item -ItemType Directory -Force -Path $orch|Out-Null; Expand-Archive (Join-Path $payload "orchestrator-context.zip") $orch -Force
  Docker $docker @("build","--progress=plain","--pull=false","--network","none","--tag","nexoops/orchestrator:$Version","--build-arg","BASE_IMAGE=$BaseOrchestrator","--build-arg","NEXO_BUILD_VERSION=$Version","--file",(Join-Path $orch "Dockerfile"),$orch)|Out-Null
  $composeText=Get-Content -LiteralPath $compose -Raw; $old='image: nexoops/orchestrator:' + '$' + '{NEXOOPS_IMAGE_VERSION:-1.0.2}'; $new="image: nexoops/orchestrator:$Version"; if(([regex]::Matches($composeText,[regex]::Escape($old))).Count -ne 1){throw "Compose mudou durante a atualização."}; $composeText=$composeText.Replace($old,$new); [IO.File]::WriteAllText($compose,$composeText,[Text.UTF8Encoding]::new($false))
  Docker $docker @("compose","--project-name","nexo-desktop","--env-file",$envPath,"-f",$compose,"up","-d","--no-build","--no-deps","orchestrator")|Out-Null; Wait-Healthy $docker $envPath $compose; Log "UPDATE PASS target=$target backup=$backup"; exit 0
} catch { Log ("UPDATE FAIL "+$_.Exception.Message); if($mutated -and $backup){try{Copy-Item (Join-Path $backup "env") $envPath -Force; Copy-Item (Join-Path $backup "compose") $compose -Force; if($docker){Docker $docker @("compose","--project-name","nexo-desktop","--env-file",$envPath,"-f",$compose,"up","-d","--no-build","--no-deps","orchestrator")|Out-Null};Log "ROLLBACK PASS"}catch{Log ("ROLLBACK FAIL "+$_.Exception.Message)}}; exit 1
} finally {if(Test-Path $stage){Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue}}
