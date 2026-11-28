$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath((Join-Path (Get-Location) '.runtime\update-1.0.3\qa'))
if (!(Test-Path (Join-Path $root 'update-qa.marker'))) {throw 'Missing isolated fixture marker'}
$install=Join-Path $root 'install'
$config=Join-Path $root 'state\config\.env'
$compose=Join-Path $install 'resources\deploy\docker-compose.desktop.yml'
$backup=Get-ChildItem (Join-Path $root 'state\backups') -Directory | Sort-Object Name | Where-Object {Test-Path (Join-Path $_.FullName 'rollback.json')} | Select-Object -First 1
$saved=Get-Content (Join-Path $backup.FullName 'rollback.json') -Raw | ConvertFrom-Json
if($saved.version -ne '1.0.2.0'){throw 'Baseline backup is not 1.0.2.0'}
docker compose --project-name nexo-update-qa --env-file $config -f $compose stop --timeout 60 orchestrator dashboard
if($LASTEXITCODE -ne 0){throw 'Unable to stop QA writers'}
foreach($file in $saved.files){
  $target=[IO.Path]::GetFullPath((Join-Path $install $file.path))
  if(!$target.StartsWith($install+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Invalid backup target'}
  if($file.existed){Copy-Item -LiteralPath (Join-Path (Join-Path $backup.FullName 'application') $file.path) -Destination $target -Force}
  elseif(Test-Path -LiteralPath $target){Remove-Item -LiteralPath $target -Force}
}
Copy-Item -LiteralPath (Join-Path $backup.FullName 'config\.env') -Destination $config -Force
# The isolated QA registry is synthetic state, separate from the real Nexo install.
# Keep it aligned with the restored 1.0.2 baseline so verification starts clean.
$qaRegistryPath='HKCU:\Software\NexoOpsUpdateQA\Existing'
if (!(Test-Path $qaRegistryPath)) { New-Item -Path $qaRegistryPath -Force | Out-Null }
Set-ItemProperty -LiteralPath $qaRegistryPath -Name DisplayName -Value 'Nexo Ops 1.0.2' -Type String
Set-ItemProperty -LiteralPath $qaRegistryPath -Name DisplayVersion -Value '1.0.2' -Type String
docker compose --project-name nexo-update-qa --env-file $config -f $compose up -d --no-deps --pull never orchestrator dashboard
if($LASTEXITCODE -ne 0){throw 'Unable to start QA baseline'}
Write-Output 'QA restored to 1.0.2.0; no database, Redis or auth data restored/removed.'
