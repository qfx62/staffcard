@echo off
cd /d "%~dp0"
if not exist .venv (
  echo Setting up Python packages, one moment...
  py -3 -m venv .venv || python -m venv .venv
  .venv\Scripts\python -m pip install -q --upgrade pip
  .venv\Scripts\python -m pip install -q -r requirements.txt
)
if not exist .env (
  echo No .env file yet. Run setup-secrets.ps1 first ^(right-click, Run with PowerShell^).
  pause
  exit /b 1
)
:loop
.venv\Scripts\python bot.py
echo Bot stopped. Restarting in 5 seconds (close this window to stop it)...
timeout /t 5 >nul
goto loop
