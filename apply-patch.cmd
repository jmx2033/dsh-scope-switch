@echo off
chcp 65001 >nul
cd /d D:\dsh-plugins\dsh-scope-switch
echo Apply host-patch to DSH (must be run with DSH CLOSED).
echo Expected: 5 targets written (registry, tools, system-prompt, skill, commands); 2 backups (tools, registry).
echo.
node host-patch\apply.mjs --apply
echo.
echo exit code = %ERRORLEVEL%
pause
