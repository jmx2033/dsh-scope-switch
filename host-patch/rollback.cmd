@echo off
chcp 65001 >nul
cd /d D:\dsh-plugins\dsh-scope-switch
node host-patch\rollback.mjs --apply
echo.
echo rollback exit code: %ERRORLEVEL%
pause
