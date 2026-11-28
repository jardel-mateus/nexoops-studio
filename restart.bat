@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\restart.ps1"
if not "%ERRORLEVEL%"=="0" pause
