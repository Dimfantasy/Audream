@echo off
rem Collect a diagnostic report for the Audream desktop app. Double-click this
rem file on the machine that shows the black window; it writes audream-diag.txt
rem next to itself. Nothing is changed on this machine.
setlocal
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0audream-diag.ps1"
echo.
echo Report: %~dp0audream-diag.txt
pause
