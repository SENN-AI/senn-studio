@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

if "%CSPL_FORCE_WINDOWS_POWERSHELL%"=="1" goto use_windows_powershell
where pwsh >nul 2>nul
if errorlevel 1 goto use_windows_powershell

pwsh -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup.ps1"
goto setup_finished

:use_windows_powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup.ps1"

:setup_finished
set "CSPL_EXIT_CODE=%ERRORLEVEL%"

echo.
if "%CSPL_EXIT_CODE%"=="0" (
  echo [SENN Studio] 安装完成。现在可以双击“启动 CSPL OBS.bat”。
) else (
  echo [SENN Studio] 安装失败，请保留上方错误信息。
)
echo.
if not "%CSPL_NO_PAUSE%"=="1" pause
exit /b %CSPL_EXIT_CODE%
