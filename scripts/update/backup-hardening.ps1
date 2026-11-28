$ErrorActionPreference = 'Stop'
$backupRoot = 'C:\ProgramData\NexoOps\backups'
$auditBackup = Join-Path $backupRoot ('hardening-1.0.3-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path $auditBackup | Out-Null
docker exec nexo-desktop-postgres-1 pg_dump -U orchestrator -d orchestrator -Fc -f /tmp/nexo-hardening-before.dump
if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL backup failed; abort changes.' }
docker exec nexo-desktop-postgres-1 pg_restore --list /tmp/nexo-hardening-before.dump | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL backup verification failed.' }
docker cp nexo-desktop-postgres-1:/tmp/nexo-hardening-before.dump (Join-Path $auditBackup 'postgres.dump')
if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL backup copy failed.' }
foreach ($item in @('config','data\whatsapp','data\media')) {
  $sourcePath = Join-Path 'C:\ProgramData\NexoOps' $item
  $targetPath = Join-Path $auditBackup $item
  if (Test-Path -LiteralPath $sourcePath) {
    robocopy.exe $sourcePath $targetPath /E /COPY:DAT /R:1 /W:1 /XJ /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw ('Backup failed: ' + $item) }
  }
}
Write-Output ('Verified private backup: ' + $auditBackup)
