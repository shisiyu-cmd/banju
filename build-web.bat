@echo off
REM ===================================================================
REM  Build the React frontend (React 19 + TypeScript + Vite).
REM
REM  Pure ASCII, same reason as the start script: cmd.exe reads .bat with the
REM  local code page and Chinese comments break parsing.
REM
REM  Node: uses the portable copy in .tools\node if present, otherwise
REM  whatever "node" is on PATH.
REM ===================================================================
setlocal
cd /d "%~dp0"
cd web

set NODE=..\.tools\node
if exist "%NODE%\npm.cmd" (
  echo Using bundled Node at .tools\node
  set NPM=%NODE%\npm.cmd
  set PATH=%NODE%;%PATH%
) else (
  where npm >nul 2>nul
  if errorlevel 1 (
    echo [ERROR] No npm found.
    echo Put a portable Node in .tools\node, or install Node 20.19+ / 22.12+.
    pause
    exit /b 1
  )
  set NPM=npm
)

if not exist node_modules (
  echo [1/2] Installing dependencies...
  call "%NPM%" install --no-audit --no-fund --cache "%~dp0web\.npm-cache"
  if errorlevel 1 goto fail
) else (
  echo [1/2] node_modules present, skip install.
)

echo [2/2] Building...
call "%NPM%" run build
if errorlevel 1 goto fail

echo.
echo Done. dist\ is ready; restart the server or refresh the page.
pause
exit /b 0

:fail
echo.
echo [ERROR] Build failed. Read the messages above.
pause
exit /b 1
