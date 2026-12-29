@echo off
setlocal
set "PROJECT=%~dp0."
if not "%~1"=="" set "PROJECT=%~f1"
cd /d "%~dp0"
set "NODE=node"
if exist "%APPDATA%\fnm\aliases\default\node.exe" set "NODE=%APPDATA%\fnm\aliases\default\node.exe"
"%NODE%" bin\bridge.js serve --open --root "%PROJECT%"
if errorlevel 1 pause
