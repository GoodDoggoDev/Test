@echo off
setlocal
cd /d "%~dp0"
if not exist keyauth.py (echo ERROR: Add the official KeyAuth keyauth.py first. See README.md & pause & exit /b 1)
py -3 -m venv .venv
if errorlevel 1 (pause & exit /b 1)
call .venv\Scripts\activate.bat
python -m pip install -r requirements.txt
if errorlevel 1 (pause & exit /b 1)
python -m PyInstaller --noconfirm --clean --onefile --windowed --hidden-import _cffi_backend --name AuroraClient --icon aurora.ico main.py
if errorlevel 1 (pause & exit /b 1)
echo Built dist\AuroraClient.exe
pause
