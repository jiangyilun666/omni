@echo off
rem ===========================================================================
rem  Omni launcher (Windows)
rem
rem    start.bat              the real desktop app  (Electron window, tray,
rem                           Ctrl+Alt+O, OS-encrypted credential vault)
rem    start.bat web          UI preview in a browser (developer mode, hot reload)
rem    start.bat prod         UI preview of the production build
rem    start.bat check        verify the toolchain and exit
rem
rem  The default is the desktop app on purpose. This is a desktop product whose
rem  interface happens to be written in web technology; the browser preview is a
rem  developer tool, not the product.
rem ===========================================================================
setlocal EnableDelayedExpansion
chcp 65001 >nul 2>&1
cd /d "%~dp0"

set "MODE=%~1"
if "%MODE%"=="" set "MODE=desktop"
set "DEV_PORT=4726"
set "PREVIEW_PORT=4727"
set "ELECTRON_BIN="
rem Some tool shells export ELECTRON_RUN_AS_NODE=1, which makes the Electron binary
rem behave as plain Node and crash on `require('electron')`. The desktop app must not
rem inherit it.
set "ELECTRON_RUN_AS_NODE="

echo.
echo   Omni - launcher
echo   ---------------------------------------------
echo   mode: %MODE%
if /i "%MODE%"=="desktop" echo   native window, tray, global key, OS keychain
if /i "%MODE%"=="web" echo   browser preview - no tray, no global key (developer mode)
echo.

rem ---------------------------------------------------------------- node
where node >nul 2>&1
if errorlevel 1 (
  echo   [x] Node.js is not on PATH.
  echo       Install Node 22 or newer from https://nodejs.org and run this again.
  goto :fail
)
for /f "tokens=*" %%v in ('node -v') do set "NODE_VERSION=%%v"
echo   [ok] node %NODE_VERSION%

rem ---------------------------------------------------------------- pnpm
where pnpm >nul 2>&1
if errorlevel 1 (
  echo   [..] pnpm not found - enabling it through corepack...
  call corepack enable >nul 2>&1
  where pnpm >nul 2>&1
  if errorlevel 1 (
    echo   [..] corepack did not work - installing pnpm globally...
    call npm install -g pnpm@12.11.2
  )
)
where pnpm >nul 2>&1
if errorlevel 1 (
  echo   [x] pnpm is still unavailable. Run: npm install -g pnpm
  goto :fail
)
for /f "tokens=*" %%v in ('pnpm -v') do set "PNPM_VERSION=%%v"
echo   [ok] pnpm %PNPM_VERSION%

rem -------------------------------------------------------------- deps
if not exist "node_modules\" (
  echo   [..] installing dependencies ^(first run, this takes a minute^)...
  call pnpm install
  if errorlevel 1 (
    echo   [x] pnpm install failed - see the output above.
    goto :fail
  )
) else (
  echo   [ok] dependencies present
)

if /i "%MODE%"=="check" goto :check
if /i "%MODE%"=="web" goto :web
if /i "%MODE%"=="prod" goto :prod
if /i "%MODE%"=="desktop" goto :desktop
echo   [x] Unknown mode "%MODE%". Use: desktop ^(default^), web, prod, check.
goto :fail

rem -------------------------------------------------------------- desktop
:desktop
call :resolve_electron
if defined ELECTRON_BIN goto :desktop_launch
goto :no_electron

:desktop_launch
if not exist "dist\index.html" (
  echo   [..] no production build yet - building one first...
  call pnpm build
  if errorlevel 1 goto :fail
)
echo   [..] opening the Omni desktop window...
rem Load the production build, not a dev server that may not be running.
set "OMNI_LOAD_BUILD=1"
if exist "node_modules\electron\dist\electron.exe" (
  call pnpm desktop
) else (
  "%ELECTRON_BIN%" --no-sandbox electron\main.cjs
)
goto :done

:no_electron
echo.
echo   [x] The desktop window needs Electron, and its binary is not installed.
echo.
echo       The interface is web technology, but the window, the tray, the global
echo       key and the OS keychain all come from Electron.
echo.
echo       [D] install Electron now        ^(one minute, ~100 MB^)
echo       [W] browser preview instead     ^(no tray, no global key^)
echo       [Q] quit
echo.
rem `set /p` with a default rather than `choice`: without a console (CI, a wrapper
rem subprocess) it falls through to the preview instead of erroring out.
set "ANSWER=W"
set /p "ANSWER=  choose [D/W/Q, default W]: "
if /i "%ANSWER%"=="D" goto :install_electron
if /i "%ANSWER%"=="Q" goto :fail
goto :web

:install_electron
echo   [..] installing Electron as a dev dependency...
call pnpm add -D electron
if errorlevel 1 (
  echo   [x] Electron could not be installed. Run: pnpm add -D electron
  goto :fail
)
set "ELECTRON_BIN="
call :resolve_electron
if not defined ELECTRON_BIN (
  echo   [x] Electron installed but no binary was found. Try: pnpm rebuild electron
  goto :fail
)
goto :desktop_launch

rem ---------------------------------------------------------------- web
:web
call :freeport %DEV_PORT%
if errorlevel 1 (
  echo   [x] port %DEV_PORT% is busy. Close the other Omni window.
  goto :fail
)
echo   [..] starting the browser preview on http://127.0.0.1:%DEV_PORT%
echo        close this window to stop.
start "" /min cmd /c "ping -n 4 127.0.0.1 >nul & start "" http://127.0.0.1:%DEV_PORT%/"
call pnpm dev
goto :done

rem --------------------------------------------------------------- prod
:prod
call :freeport %PREVIEW_PORT%
if errorlevel 1 (
  echo   [x] port %PREVIEW_PORT% is busy.
  goto :fail
)
echo   [..] building for production...
call pnpm build
if errorlevel 1 (
  echo   [x] build failed.
  goto :fail
)
echo   [..] starting the production preview on http://127.0.0.1:%PREVIEW_PORT%
start "" /min cmd /c "ping -n 4 127.0.0.1 >nul & start "" http://127.0.0.1:%PREVIEW_PORT%/"
call pnpm preview
goto :done

rem --------------------------------------------------------------- check
:check
call :resolve_electron
if defined ELECTRON_BIN (
  echo   [ok] Electron: %ELECTRON_BIN%
) else (
  echo   [..] Electron is not installed - "start.bat" will offer to install it,
  echo        "start.bat web" previews the interface without it.
)
echo.
echo   [ok] toolchain looks good.
goto :done

rem -------------------------------------------------------------- helpers
:resolve_electron
rem Prefers an explicit OMNI_ELECTRON, then the npm package's own binary.
if defined OMNI_ELECTRON if exist "%OMNI_ELECTRON%" set "ELECTRON_BIN=%OMNI_ELECTRON%"
if not defined ELECTRON_BIN if exist "node_modules\electron\dist\electron.exe" set "ELECTRON_BIN=node_modules\electron\dist\electron.exe"
exit /b 0

:freeport
rem Returns errorlevel 1 when something is already listening on %1.
netstat -ano | findstr /r /c:":%~1 .*LISTENING" >nul 2>&1
if errorlevel 1 exit /b 0
exit /b 1

:fail
echo.
echo   Launch aborted.
pause
exit /b 1

:done
echo.
echo   Omni stopped.
endlocal
exit /b 0
