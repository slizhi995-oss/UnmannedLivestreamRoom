@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
    echo 请先安装 Node.js 22.12 或更新版本。
    pause
    exit /b 1
)
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=12)?0:1)"
if errorlevel 1 (
    echo 当前 Node.js 版本过旧，请安装 Node.js 22.12 或更新版本。
    pause
    exit /b 1
)
if not exist "node_modules\vite\bin\vite.js" (
    call npm.cmd ci
    if errorlevel 1 (
        pause
        exit /b 1
    )
)
call npm.cmd run build
if errorlevel 1 (
    pause
    exit /b 1
)
call npm.cmd start
if errorlevel 1 pause
