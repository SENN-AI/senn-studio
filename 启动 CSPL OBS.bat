@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo [SENN Studio] 未检测到 Node.js。请先安装 Node.js 24 LTS，再运行“首次安装.bat”。
  echo.
  pause
  exit /b 1
)

if not exist "node_modules\" (
  echo.
  echo [SENN Studio] 尚未安装依赖。请先双击“首次安装.bat”。
  echo.
  pause
  exit /b 1
)

if not exist "dist\index.html" (
  echo.
  echo [SENN Studio] 尚未生成生产文件。请先双击“首次安装.bat”。
  echo.
  pause
  exit /b 1
)

call npm.cmd start
if errorlevel 1 (
  echo [SENN Studio] 启动失败。请查看上方错误，确认端口空闲且已完成安装。
  pause
  exit /b 1
)
endlocal
