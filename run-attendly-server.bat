@echo off
setlocal
cd /d "%~dp0"
node "%~dp0server.js"
if errorlevel 1 echo Attendly server stopped with an error. Read the message above.
