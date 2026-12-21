@echo off
cd /d "%~dp0"
where node >nul 2>nul || (echo Bitte zuerst Node.js ab Version 24 installieren: https://nodejs.org & pause & exit /b 1)
if not exist node_modules\pg call npm install --omit=dev
node server.js
pause
