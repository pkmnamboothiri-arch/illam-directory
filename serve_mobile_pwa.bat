@echo off
cd /d "%~dp0"
echo ============================================================
echo  Illam Directory Mobile - Local Test / PWA Server
echo ============================================================
echo Open on your phone (same Wi-Fi) or PC browser:
echo.
python -c "import socket; s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM); s.connect(('8.8.8.8',80)); print('  Phone URL: http://' + s.getsockname()[0] + ':8775/'); s.close()" 2>nul
echo   Local URL: http://127.0.0.1:8775/
echo.
python -m http.server 8775 --bind 0.0.0.0
pause
