@echo off
setlocal
cd /d "%~dp0"
set "AGY=%~dp0.runtime\agy.exe"
if not exist "%AGY%" set "AGY=%USERPROFILE%\AppData\Local\agy\bin\agy.exe"
if not exist "%AGY%" set "AGY=agy"
"%AGY%" login
if errorlevel 1 (
  echo Sign-in did not complete. Check Antigravity CLI and retry.
) else (
  echo Signed in. You can now close this window.
)
pause
