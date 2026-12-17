@echo off
chcp 65001 >nul
cd /d D:\dsh-plugins\dsh-scope-switch
node host-patch\deploy.mjs --apply
echo.
echo deploy exit code: %ERRORLEVEL%
pause
