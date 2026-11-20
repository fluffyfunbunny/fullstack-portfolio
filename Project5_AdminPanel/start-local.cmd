@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if not errorlevel 1 goto standard
set "NODE_EXE="
for /d %%D in ("%LOCALAPPDATA%\OpenAI\Codex\runtimes\cua_node\*") do if exist "%%~D\bin\node.exe" set "NODE_EXE=%%~D\bin\node.exe"
if not defined NODE_EXE (
  echo Install Node.js 24 LTS with npm, then run npm install and npm start.
  pause
  exit /b 1
)
for %%N in ("%NODE_EXE%") do set "NODE_DIR=%%~dpN"
set "PATH=%NODE_DIR%;%PATH%"
if not exist node_modules\express\package.json (
  "%NODE_EXE%" "%NODE_DIR%node_modules\corepack\dist\npm.js" install --ignore-scripts --no-audit --no-fund
  if errorlevel 1 goto finish
)
"%NODE_EXE%" server.js
goto finish
:standard
if not exist node_modules\express\package.json call npm install --ignore-scripts --no-audit --no-fund
if errorlevel 1 goto finish
node server.js
:finish
pause
