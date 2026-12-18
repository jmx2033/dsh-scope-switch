@echo off
chcp 65001 >nul
cd /d D:\dsh-plugins\dsh-scope-switch
echo === DSH upgrade -> rebase host-patch snapshots (run with DSH CLOSED) ===
echo.
echo [1/3] dry-run: classify each installed lib (same / patched-kept / NEW-SOURCE)
node host-patch\rebase.mjs
if errorlevel 2 goto :end
echo.
echo Press any key to APPLY rebase (archive old original/patched + restage new originals + make-patches)...
pause >nul
echo.
echo [2/3] rebase --apply
node host-patch\rebase.mjs --apply
if errorlevel 1 goto :failed
echo.
echo [3/3] dry-run apply (to review what will be written)
node host-patch\apply.mjs
if errorlevel 2 goto :failed
echo.
echo Dry-run OK. Re-run this script with --apply for the final write:
echo     node host-patch\apply.mjs --apply
goto :end
:failed
echo.
echo Rebase/apply precheck FAILED — fix the error above first (nothing partially deployed by this script).
:end
echo.
pause
