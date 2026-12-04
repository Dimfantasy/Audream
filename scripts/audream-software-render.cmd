@echo off
rem Start Audream with software rendering (no GPU).
rem
rem Use this when the app's window is a black rectangle: the WebView2 runtime is
rem there, but nothing is painted. That is a graphics path problem, not a server
rem problem, and this rules it in or out in one double-click.
rem
rem If the window shows the app this way, the machine's GPU driver (or a remote
rem session / virtual machine) is what breaks it — tell whoever built this app.
setlocal
set "EXE="
if not defined EXE if exist "%LOCALAPPDATA%\Audream\Audream.exe" set "EXE=%LOCALAPPDATA%\Audream\Audream.exe"
if not defined EXE if exist "%ProgramFiles%\Audream\Audream.exe" set "EXE=%ProgramFiles%\Audream\Audream.exe"
if not defined EXE if exist "%ProgramFiles(x86)%\Audream\Audream.exe" set "EXE=%ProgramFiles(x86)%\Audream\Audream.exe"
if not defined EXE if exist "D:\Audream\Audream.exe" set "EXE=D:\Audream\Audream.exe"
if not defined EXE if exist "%~dp0..\Audream.exe" set "EXE=%~dp0..\Audream.exe"
if not defined EXE (
  echo.
  echo Could not find Audream.exe in the usual install folders.
  echo Edit this file and set EXE to the full path of Audream.exe.
  echo.
  pause
  exit /b 1
)
echo Starting "%EXE%" with software rendering...
set WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--disable-gpu
start "" "%EXE%"
