@echo off
setlocal
cd /d "%~dp0"
set "sdk=electron-v38.8.6-win32-x64.zip"
set "expected=366ae2b4aa9e6bc89b98c8b5831d46303e45cd49b2970c2b3921de5f2fcfc2e1"
if not exist "%sdk%" (
  echo Missing runtime: Put the original %sdk% next to Build-Windows.cmd, then run this again.
  pause
  exit /b 1
)
if exist "Desktop-x64" (
  echo Please choose a clean directory. Desktop-x64 already exists.
  pause
  exit /b 1
)
if not exist "app\main.cjs" exit /b 1
if not exist "desktop-service\public\music.html" exit /b 1
powershell.exe -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; if ((Get-FileHash -LiteralPath $env:sdk -Algorithm SHA256).Hash -ne $env:expected) { throw 'Runtime SHA-256 mismatch' }; Expand-Archive -LiteralPath $env:sdk -DestinationPath 'Desktop-x64'; if (!(Test-Path -LiteralPath 'Desktop-x64\electron.exe')) {throw 'Runtime missing'}"
if errorlevel 1 goto failed
xcopy "app\*" "Desktop-x64\resources\app\" /E /I /Y /Q >nul
if errorlevel 1 goto failed
xcopy "desktop-service\*" "Desktop-x64\resources\desktop-service\" /E /I /Y /Q >nul
if errorlevel 1 goto failed
ren "Desktop-x64\electron.exe" "Tongpin.exe"
if errorlevel 1 goto failed
echo App is ready. Keep all files together and open Desktop-x64\Tongpin.exe
pause
exit /b 0
:failed
echo Packaging failed. Check disk space and runtime integrity.
pause
exit /b 1
