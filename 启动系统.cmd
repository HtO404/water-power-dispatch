@echo off
title 区域小水电发电量预测与优化调度应用软件 1.0（调度侧）
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先安装 Node.js 22 或更高版本。
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [1/3] 首次运行，正在安装依赖，请稍候...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo [错误] 依赖安装失败
    pause
    exit /b 1
  )
) else (
  echo [1/3] 依赖已就绪
)

if not exist "web\dist\index.html" (
  echo [2/3] 正在构建前端...
  call npm run build
  if errorlevel 1 (
    echo [错误] 前端构建失败
    pause
    exit /b 1
  )
) else (
  echo [2/3] 前端构建产物已就绪
)

echo [3/3] 启动服务： http://127.0.0.1:3001
start "" "http://127.0.0.1:3001"
node server\src\index.js
pause
