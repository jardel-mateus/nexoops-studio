@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install.ps1"
set CODE=%ERRORLEVEL%
if not "%CODE%"=="0" pause
exit /b %CODE%
