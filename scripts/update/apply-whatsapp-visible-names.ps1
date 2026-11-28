[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][string]$PayloadZip,
  [switch]$SelfTest,
  [string]$InstallDir="",
  [string]$ProgramDataDir=""
)
$ErrorActionPreference="Stop"
$ProgressPreference="SilentlyContinue"
Add-Type -AssemblyName System.IO.Compression.FileSystem
$Version="1.0.2-whatsapp-visible-names-multi"
$FallbackBase="nexoops/orchestrator:1.0.2-contact-slot-names-fix"
$Previous="nexoops/orchestrator:$Version"
$stage=Join-Path ([IO.Path]::GetTempPath()) ("nexo-whatsapp-visible-names-multi-"+[guid]::NewGuid().ToString("N"))
$payload=Join-Path $stage "payload"
$script:logPaths=New-Object 'System.Collections.Generic.List[string]'
$script:logPaths.Add((Join-Path ([IO.Path]::GetTempPath()) "nexoops-whatsapp-visible-names-multi.log"))
function Log([string]$s){
  $line=((Get-Date).ToUniversalTime().ToString("o")+" "+$s)
  foreach($p in @($script:logPaths)){
    try{
      $dir=Split-Path -Parent $p
      if($dir){New-Item -ItemType Directory -Force -Path $dir -ErrorAction SilentlyContinue|Out-Null}
      Add-Content -LiteralPath $p -Value $line -Encoding UTF8 -ErrorAction SilentlyContinue
    }catch{}
  }
}
function Hash([string]$p){(Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant()}
function Docker([string]$exe,[string[]]$Arguments){
  Log ("DOCKER "+($Arguments -join " "))
  $psi=[Diagnostics.ProcessStartInfo]::new();$psi.FileName=$exe;$psi.UseShellExecute=$false;$psi.CreateNoWindow=$true;$psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true
  $psi.Arguments=(($Arguments|ForEach-Object {'"'+([string]$_).Replace('"','\"')+'"'}) -join ' ')
  $p=[Diagnostics.Process]::new();$p.StartInfo=$psi;if(-not $p.Start()){throw "Não foi possível iniciar o Docker CLI."}
  $stdout=$p.StandardOutput.ReadToEndAsync();$stderr=$p.StandardError.ReadToEndAsync();$p.WaitForExit();$text=(($stdout.Result+[Environment]::NewLine+$stderr.Result).Trim());$code=$p.ExitCode;$p.Dispose()
  if($code -ne 0){throw $text};return $text
}
function FindDocker{$c=Get-Command docker.exe -CommandType Application -ErrorAction SilentlyContinue;if($c){return $c.Source};foreach($r in @($env:ProgramW6432,$env:ProgramFiles,[Environment]::GetEnvironmentVariable("ProgramFiles(x86)"))){if($r){$p=Join-Path $r "Docker\Docker\resources\bin\docker.exe";if(Test-Path $p){return $p}}};throw "Docker não está disponível."}
function FindInstall{foreach($p in @($InstallDir,(Join-Path $env:ProgramW6432 "NexoOps"),(Join-Path $env:ProgramFiles "NexoOps"),(Join-Path $env:ProgramFiles "Nexo Ops"))){if($p -and (Test-Path (Join-Path $p "resources\deploy\docker-compose.desktop.yml"))){return [IO.Path]::GetFullPath($p)}};throw "Instalação Nexo Ops não encontrada."}
function FindData{if($ProgramDataDir){return [IO.Path]::GetFullPath($ProgramDataDir)};foreach($n in @("NexoOps","Nexo Ops")){ $p=Join-Path $env:ProgramData $n;if(Test-Path (Join-Path $p "config\.env")){return [IO.Path]::GetFullPath($p)}};throw "Dados persistentes Nexo Ops não encontrados."}
function ProjectName([string]$composeText){$m=[regex]::Match($composeText,'(?m)^\s*name:\s*([^\s#]+)');if($m.Success){return $m.Groups[1].Value};return "nexo-desktop"}
function ReadEnv([string]$path){
  $values=@{}
  if(Test-Path -LiteralPath $path){
    foreach($line in Get-Content -LiteralPath $path -ErrorAction SilentlyContinue){
      if($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$'){
        $value=$matches[2].Trim();if(($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'"))){$value=$value.Substring(1,$value.Length-2)}
        $values[$matches[1]]=$value
      }
    }
  }
  return $values
}
function ExpandComposeVariables([string]$value,[hashtable]$values){
  return [regex]::Replace($value,'\$\{(?<name>[A-Za-z_][A-Za-z0-9_]*)(?::-(?<default>[^}]*))?\}',{param($m)$name=$m.Groups['name'].Value;if($values.ContainsKey($name) -and [string]$values[$name]){return [string]$values[$name]};return $m.Groups['default'].Value})
}
function OrchestratorImage([string]$composeText,[hashtable]$envValues){
  $m=[regex]::Match($composeText,'(?m)^\s*image:\s*(nexoops/orchestrator:[^\s#]+)');if($m.Success){$raw=$m.Groups[1].Value;return [pscustomobject]@{Raw=$raw;Resolved=(ExpandComposeVariables $raw $envValues)}};throw "Imagem do Orchestrator não encontrada no compose."
}
function WaitHealthy([string]$docker,[string]$project,[string]$envPath,[string]$compose){
  $until=(Get-Date).AddSeconds(60);$runningSince=$null;$id=$null
  do{
    try{
      $id=(Docker $docker @("compose","--project-name",$project,"--env-file",$envPath,"-f",$compose,"ps","-q","orchestrator")).Trim()
      if($id){
        $state=(Docker $docker @("inspect","--format","{{.State.Status}}|{{.State.ExitCode}}|{{.State.Error}}|{{.State.FinishedAt}}",$id)).Trim()
        if($state.StartsWith("running|")){
          if(-not $runningSince){$runningSince=Get-Date}
          if(((Get-Date)-$runningSince).TotalSeconds -ge 15){return}
        }else{$runningSince=$null;Log ("ORCHESTRATOR_STATE "+$state)}
      }
    }catch{Log ("ORCHESTRATOR_WAIT_ERROR "+$_.Exception.Message)}
    Start-Sleep 2
  }while((Get-Date)-lt $until)
  if($id){try{Log ("ORCHESTRATOR_LOG "+(Docker $docker @("logs","--tail","80",$id)))}catch{}}
  throw "Orchestrator não permaneceu running."
}
$backup=$null;$compose=$null;$envPath=$null;$docker=$null;$project="nexo-desktop";$changed=$false
try{
  New-Item -ItemType Directory -Force -Path $stage|Out-Null;Expand-Archive -LiteralPath $PayloadZip -DestinationPath $payload -Force
  $manifest=Get-Content (Join-Path $payload "manifest.json") -Raw|ConvertFrom-Json;$zip=Join-Path $payload "orchestrator-context.zip";if($manifest.version -ne $Version){throw "Payload incompatível; versão inesperada."};if((Hash $zip) -ne [string]$manifest.sha256){throw "Hash do payload inválido."}
  if($SelfTest){Log "SELFTEST PASS";exit 0}
  $target=FindInstall;$data=FindData;$stableLog=Join-Path $data "updates\whatsapp-visible-names.log";if(-not $script:logPaths.Contains($stableLog)){$script:logPaths.Add($stableLog)};Log ("INSTALL=$target DATA=$data");$envPath=Join-Path $data "config\.env";$compose=Join-Path $target "resources\deploy\docker-compose.desktop.yml";$docker=FindDocker;$composeText=Get-Content $compose -Raw;$project=ProjectName $composeText;$envValues=ReadEnv $envPath;$imageInfo=OrchestratorImage $composeText $envValues;$active=$imageInfo.Resolved;$activeRaw=$imageInfo.Raw
  # Some older installers persisted the literal Compose expression in the
  # file. Docker rejects that expression as an image reference. Resolve the
  # image from the currently running service before inspecting or rebuilding.
  if($active -match '\$\{'){
    $runningBefore=(Docker $docker @("compose","--project-name",$project,"--env-file",$envPath,"-f",$compose,"ps","-q","orchestrator")).Trim()
    if($runningBefore){$active=(Docker $docker @("inspect","--format","{{.Config.Image}}",$runningBefore)).Trim()}
    if(-not $active -or $active -match '\$\{'){$active=$FallbackBase}
    Log ("COMPOSE_IMAGE_RESOLVED_FROM_RUNTIME=$active")
  }
  Log ("PROJECT=$project ACTIVE_IMAGE=$active RAW_IMAGE=$activeRaw PAYLOAD_BASE=$($manifest.baseImage)")
  if(((Docker $docker @("info","--format","{{.OSType}}"))).Trim() -ne "linux"){throw "Docker Engine Linux não está pronto."}
  if($active -notlike "nexoops/orchestrator:*"){throw "Imagem ativa do Orchestrator incompatível: $active"}
  # Do not treat an already-active tag as a no-op. The same tag is reused for
  # surgical revisions, and skipping here would leave an older broken payload
  # installed while reporting success.
  Docker $docker @("image","inspect",$active)|Out-Null;$running=(Docker $docker @("compose","--project-name",$project,"--env-file",$envPath,"-f",$compose,"ps","-q","orchestrator")).Trim();if($running){$img=(Docker $docker @("inspect","--format","{{.Config.Image}}",$running)).Trim();if($img -and $img -ne $active){throw "Compose/Orchestrator divergentes: compose=$active container=$img"}}
  $backup=Join-Path $data ("backups\whatsapp-visible-names-"+(Get-Date -Format "yyyyMMdd-HHmmss"));New-Item -ItemType Directory -Force -Path $backup|Out-Null;Copy-Item $compose (Join-Path $backup "compose") -Force;Copy-Item $envPath (Join-Path $backup "env") -Force
  $updateRoot=Join-Path $data "updates\Whatsapp-Visible-Names";$ctx=Join-Path $updateRoot "orchestrator";if(Test-Path $ctx){Remove-Item $ctx -Recurse -Force};New-Item -ItemType Directory -Force -Path $ctx|Out-Null;Expand-Archive (Join-Path $payload "orchestrator-context.zip") $ctx -Force
  # Always rebuild the fixed tag: a previous failed attempt may have left a
  # broken image with the same tag, and reusing it would reintroduce the crash.
  Docker $docker @("build","--progress=plain","--no-cache","--pull=false","--network","none","--tag",$Previous,"--build-arg","BASE_IMAGE=$active","--file",(Join-Path $ctx "Dockerfile"),$ctx)|Out-Null
  $composeText=$composeText.Replace("image: $activeRaw","image: $Previous");[IO.File]::WriteAllText($compose,$composeText,[Text.UTF8Encoding]::new($false));$changed=$true;Docker $docker @("compose","--project-name",$project,"--env-file",$envPath,"-f",$compose,"up","-d","--no-build","--no-deps","--force-recreate","orchestrator")|Out-Null;WaitHealthy $docker $project $envPath $compose;Log "UPDATE PASS backup=$backup base=$active";exit 0
}catch{Log ("UPDATE FAIL "+$_.Exception.Message);try{if($changed -and $backup){Copy-Item (Join-Path $backup "compose") $compose -Force;Copy-Item (Join-Path $backup "env") $envPath -Force;if($docker){Docker $docker @("compose","--project-name",$project,"--env-file",$envPath,"-f",$compose,"up","-d","--no-build","--no-deps","--force-recreate","orchestrator")|Out-Null};Log "ROLLBACK PASS"}}catch{Log ("ROLLBACK FAIL "+$_.Exception.Message)};exit 1}finally{if(Test-Path $stage){Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue}}
