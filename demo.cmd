@echo off
setlocal
cd /d "%~dp0"
set "NODE=node"
if exist "%APPDATA%\fnm\aliases\default\node.exe" set "NODE=%APPDATA%\fnm\aliases\default\node.exe"
"%NODE%" bin\bridge.js demo --open
if errorlevel 1 pause
