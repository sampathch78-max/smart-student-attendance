@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"

set "NODE_EXE="
if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE for /f "delims=" %%N in ('where node 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%N"
if not defined NODE_EXE (
  echo Node.js was not found. Install Node.js 24 or newer, then run this file again.
  echo Download it from https://nodejs.org/
  pause
  exit /b 1
)

set "URL_FILE=%~dp0data\attendly-url.txt"
set "SERVER_URL=http://127.0.0.1:4173"
set "CHROME_EXE="
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "CHROME_EXE=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not defined CHROME_EXE if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "CHROME_EXE=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not defined CHROME_EXE if exist "%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe" set "CHROME_EXE=%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"

rem Reuse an already-running Attendly server on the default port.
"%NODE_EXE%" -e "fetch('http://127.0.0.1:4173/api/status').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >nul 2>&1
if not errorlevel 1 goto open_app

rem Reuse an Attendly server that selected an alternate port.
if exist "%URL_FILE%" set /p SERVER_URL=<"%URL_FILE%"
if defined SERVER_URL (
  "%NODE_EXE%" -e "fetch('!SERVER_URL!/api/status').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >nul 2>&1
  if not errorlevel 1 goto open_app
)

start "Attendly server" /D "%~dp0" cmd.exe /k call run-attendly-server.bat
for /l %%I in (1,1,15) do (
  if exist "%URL_FILE%" set /p SERVER_URL=<"%URL_FILE%"
  if defined SERVER_URL (
    "%NODE_EXE%" -e "fetch('!SERVER_URL!/api/status').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >nul 2>&1
    if not errorlevel 1 goto open_app
  )
  timeout /t 1 /nobreak >nul
)

echo Attendly did not start. Check the Attendly server window for the error message.
pause
exit /b 1

:open_app
if defined CHROME_EXE (
  start "" "!CHROME_EXE!" "!SERVER_URL!"
) else (
  start "" "!SERVER_URL!"
)
