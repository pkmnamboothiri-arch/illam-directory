@echo off
cd /d "%~dp0"
echo ============================================================
echo  Building Mobile Release (Fixed Database)
echo ============================================================
python build_single_file.py %*
if %ERRORLEVEL% NEQ 0 (
  echo.
  echo Build FAILED!
  pause
  exit /b %ERRORLEVEL%
)
echo.
echo Ready to publish/share:
echo   1) Upload the entire "mobile" folder (excluding *.py / *.bat) to Netlify / GitHub Pages
echo      and send that link to members to Install App (PWA).
echo   2) Or share mobile\IllamDirectoryMobile.html directly.
pause
