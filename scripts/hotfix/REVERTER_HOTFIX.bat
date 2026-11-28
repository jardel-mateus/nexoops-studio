@echo off
setlocal
title Nexo Ops - Reverter hotfix de nomes
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Hotfix.ps1" -Mode Revert
set "RESULT=%ERRORLEVEL%"
if not "%RESULT%"=="0" (
  echo.
  echo Rollback nao confirmado. Backups permanecem em C:\ProgramData\NexoOps\backups.
) else (
  echo.
  echo Versao anterior restaurada.
)
echo.
pause
exit /b %RESULT%
