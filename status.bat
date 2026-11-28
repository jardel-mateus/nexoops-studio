@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\status.ps1"
if not "%ERRORLEVEL%"=="0" pause
