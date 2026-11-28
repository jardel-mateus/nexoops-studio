param([ValidateSet('rollback','success','repeat','backup-failure')][string]$Case='success')
$ErrorActionPreference='Stop'
$root=Join-Path (Get-Location) '.runtime\update-1.0.3\qa'
$exe=Join-Path (Get-Location) 'dist-release\NexoOps-Update-1.0.3.exe'
$env:__COMPAT_LAYER='RunAsInvoker'
$arguments=@('/S',('/FIXTURE="'+$root+'"'))
if($Case -eq 'rollback') {$arguments+='/FAILHEALTH'}
$lock=$null
$logPath=Join-Path $root 'state\logs\update-1.0.3.log'
$logBefore=if(Test-Path $logPath){[IO.File]::ReadAllText($logPath).Length}else{0}
try {
  if($Case -eq 'backup-failure') {$lock=[IO.File]::Open((Join-Path $root 'state\data\whatsapp\preservation-sentinel.json'),[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)}
  $before=(Get-Item (Join-Path $root 'install\NexoOps.exe')).VersionInfo.ProductVersion
  $process=Start-Process -FilePath $exe -ArgumentList $arguments -WindowStyle Hidden -PassThru
  Write-Output ('Started '+$Case+' updater PID '+$process.Id+'; version '+$before)
  $process.WaitForExit()
  $after=(Get-Item (Join-Path $root 'install\NexoOps.exe')).VersionInfo.ProductVersion
  $result=@{case=$Case;exitCode=$process.ExitCode;before=$before;after=$after;at=(Get-Date -Format o)}
  $result|ConvertTo-Json|Set-Content (Join-Path $root ('result-'+$Case+'.json')) -Encoding UTF8
  $result|ConvertTo-Json
  $newLog=[IO.File]::ReadAllText($logPath).Substring($logBefore)
  if($Case -eq 'rollback' -and ($newLog -notmatch 'Falha de health injetada' -or $newLog -notmatch 'vers.o anterior foi restaurada' -or $newLog -match 'ROLLBACK FALHOU')){throw 'Rollback scenario was not reached/restored'}
  if($Case -eq 'backup-failure' -and $newLog -notmatch 'N.o foi poss.vel criar o backup. Nenhuma altera..o foi realizada.'){throw 'Expected backup failure was not reached'}
  if($Case -in @('rollback','backup-failure')) {if($process.ExitCode -eq 0 -or $before -ne $after){throw 'Failure path did not preserve previous version'}}
  elseif($process.ExitCode -ne 0 -or $after -ne '1.0.3.0'){throw 'Update failed'}
} finally {if($lock){$lock.Dispose()};Remove-Item Env:__COMPAT_LAYER -ErrorAction SilentlyContinue}
