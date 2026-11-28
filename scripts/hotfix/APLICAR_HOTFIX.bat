@echo off
setlocal
title Nexo Ops - Aplicar hotfix de nomes
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Hotfix.ps1" -Mode Apply
set "RESULT=%ERRORLEVEL%"
if not "%RESULT%"=="0" (
  echo.
  echo Hotfix nao aplicado. Verifique a mensagem acima e o log em C:\ProgramData\NexoOps\logs.
) else (
  echo.
  echo Hotfix aplicado e validado.
)
echo.
pause
exit /b %RESULT%
