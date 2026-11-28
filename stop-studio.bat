@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-studio.ps1" -Stop
pause
