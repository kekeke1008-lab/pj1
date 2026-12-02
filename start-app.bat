@echo off
cd /d "%~dp0"
title Finance News Tracker launcher

where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Node.js was not found. Install Node.js 18+ from https://nodejs.org and try again.
  pause
  exit /b 1
)

if not exist "node_modules\concurrently" (
  echo Installing dependencies, please wait...
  call npm run install:all
  call npm install
)

rem Already running? Just open the page.
curl -s -o nul http://localhost:5173 >nul 2>&1
if not errorlevel 1 goto ready

start "Finance News Tracker SERVER - close this window to stop" cmd /k npm run dev

echo Waiting for the server to start...
set count=0

:waitloop
curl -s -o nul http://localhost:5173 >nul 2>&1
if not errorlevel 1 goto ready
set /a count+=1
if %count% GEQ 60 goto slow
timeout /t 1 /nobreak >nul
goto waitloop

:ready
start "" http://localhost:5173
exit /b 0

:slow
echo.
echo The server is taking longer than expected.
echo Check the SERVER window for error messages (for example EADDRINUSE = port 4000/5173 already in use).
pause
start "" http://localhost:5173
