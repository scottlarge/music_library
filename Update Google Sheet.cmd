@echo off
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js 18 or newer is required for the Google Sheet updater.
  pause
  exit /b 1
)
node google-updater.mjs
if errorlevel 1 pause
