@echo off
REM ===================================================================
REM  Relationship Workbench - one click start
REM
REM  This file must stay pure ASCII. cmd.exe parses .bat with the local
REM  code page, and Chinese comments broke it once already
REM  ("'?echo' is not recognized as an internal or external command").
REM  All user-facing Chinese lives in server\app.py instead.
REM
REM  Model key: put it in config.local.json (deepseek_api_key).
REM  Environment variable DEEPSEEK_API_KEY wins if both are set.
REM ===================================================================
setlocal
cd /d "%~dp0"

where python >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Python not found in PATH.
  echo Install Python 3.10+ and try again.
  pause
  exit /b 1
)

if not exist "data\k_index.json" (
  echo [SETUP] Building knowledge index, first run only...
  python -X utf8 tools\build_knowledge.py
  python -X utf8 tools\build_k_index.py
)

if not exist "web\dist\index.html" (
  echo [WARN] web\dist not found. The page will say "frontend not built".
  echo        Run build-web.bat once, then start this again.
  echo.
)

echo.
echo Starting server on http://127.0.0.1:8770/
echo Close this window to stop.
echo Model key is read from config.local.json when DEEPSEEK_API_KEY is unset.
echo.

start "" http://127.0.0.1:8770/
python -X utf8 server\app.py --port 8770

pause
