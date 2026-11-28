$ErrorActionPreference='Stop'
$root=Join-Path (Get-Location) '.runtime\update-1.0.3\qa-downgrade'
New-Item -ItemType Directory -Force -Path (Join-Path $root 'install') | Out-Null
Set-Content (Join-Path $root 'update-qa.marker') 'NexoOpsUpdateQA'
$exe=Join-Path $root 'install\NexoOps.exe'
Copy-Item -LiteralPath 'C:\Program Files\NexoOps\NexoOps.exe' -Destination $exe -Force
& 'C:\Users\Pc\Downloads\projetos\NexoOps-Desktop\desktop\node_modules\electron-winstaller\vendor\rcedit.exe' $exe --set-product-version 1.0.4.0 --set-file-version 1.0.4.0
if($LASTEXITCODE -ne 0){throw 'Unable to prepare downgrade fixture'}
$env:__COMPAT_LAYER='RunAsInvoker'
try{
  $p=Start-Process -FilePath (Join-Path (Get-Location) 'dist-release\NexoOps-Update-1.0.3.exe') -ArgumentList @('/S',('/FIXTURE="'+$root+'"')) -WindowStyle Hidden -PassThru
  $p.WaitForExit()
  if($p.ExitCode -ne 1 -or (Get-Item $exe).VersionInfo.ProductVersion -ne '1.0.4.0'){throw 'Downgrade was not blocked'}
  $log=Get-Content (Join-Path $root 'state\logs\update-1.0.3.log') -Raw
  if($log -notmatch 'Downgrade bloqueado'){throw 'Unexpected failure'}
  Write-Output 'Downgrade from 1.0.4.0 BLOCKED; no Docker operations or data changes.'
}finally{Remove-Item Env:__COMPAT_LAYER -ErrorAction SilentlyContinue}
