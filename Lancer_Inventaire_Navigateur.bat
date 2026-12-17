@echo off
setlocal EnableExtensions
title Inventaire Douchette - Navigateur
set "HOST=127.0.0.1"
set "PORT=8010"
set "URL=http://%HOST%:%PORT%/"
set "HERE=%~dp0"

set "EXE=%HERE%inventory-backend.exe"
if not exist "%EXE%" set "EXE=%HERE%dist-backend\inventory-backend\inventory-backend.exe"
if not exist "%EXE%" set "EXE=%HERE%backend\inventory-backend.exe"
if not exist "%EXE%" (
  echo [ERREUR] Serveur autonome introuvable.
  echo Lancez : npm run build:browser
  pause
  exit /b 1
)

set "INVENTORY_HOST=%HOST%"
set "INVENTORY_PORT=%PORT%"
set "INVENTORY_DATA_DIR=%HERE%data"
if exist "%HERE%dist\index.html" set "INVENTORY_FRONTEND_DIR=%HERE%dist"

rem Instance deja active : ouvrir le navigateur sans relancer le serveur.
powershell -NoProfile -ExecutionPolicy Bypass -Command "try { if ((Invoke-WebRequest -UseBasicParsing -TimeoutSec 1 '%URL%api/health').StatusCode -eq 200) { exit 0 } } catch {}; exit 1"
if not errorlevel 1 (
  start "" "%URL%"
  exit /b 0
)

rem Ouvre le navigateur des que /api/health repond, pendant que le serveur tourne au premier plan.
start "" /b powershell -NoProfile -ExecutionPolicy Bypass -Command "$end=(Get-Date).AddSeconds(60); while((Get-Date) -lt $end){ try { if ((Invoke-WebRequest -UseBasicParsing -TimeoutSec 1 '%URL%api/health').StatusCode -eq 200) { Start-Process '%URL%'; exit 0 } } catch {}; Start-Sleep -Milliseconds 500 }; exit 1"

"%EXE%"
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
  echo.
  echo [ERREUR] Le serveur s'est arrete avec le code %EXIT_CODE%.
  pause
)
exit /b %EXIT_CODE%
