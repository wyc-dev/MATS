@echo off
rem Double-click this file to start MATS on Windows.
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   MATS needs Node.js, a free program. Its download page opens now.
  echo   Install it, then double-click start.bat again.
  echo.
  start "" "https://nodejs.org/en/download"
  pause
  exit /b 1
)

call npm start
pause
