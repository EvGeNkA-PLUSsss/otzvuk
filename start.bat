@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

where python >nul 2>nul
if %errorlevel%==0 (
  python run.py
  goto done
)

where py >nul 2>nul
if %errorlevel%==0 (
  py -3 run.py
  goto done
)

echo.
echo Python 3 not found. Install Python 3 or run a local web server manually.
echo.
pause

:done
endlocal
