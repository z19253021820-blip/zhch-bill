@echo off
chcp 65001 >nul 2>&1
echo ============================================
echo   记账系统 - Electron Windows 桌面版打包
echo ============================================
echo.

REM ---------- 前置检查 ----------
echo [1/4] 检查依赖...

where node >nul 2>&1
if %errorlevel% neq 0 (
    echo [错误] 未找到 Node.js，请先安装 Node.js 18+
    echo 下载: https://nodejs.org/
    goto :fail
)

cd /d "%~dp0.."

if not exist "node_modules\electron\dist\electron.exe" (
    echo.
    echo [首次运行] Electron 二进制未下载，正在安装...
    echo （文件较大约 150MB，请耐心等待，可能需要 1-5 分钟）
    echo.
    set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
    call node node_modules\electron\install.js
    if %errorlevel% neq 0 (
        echo [错误] Electron 安装失败
        echo 可尝试手动执行:
        echo   set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
        echo   npm install electron --save-dev
        goto :fail
    )
    echo.
    echo Electron 安装完成！
    echo.
)

REM ---------- 开发模式启动（可选） ----------
if "%~1" == "dev" (
    echo 启动 Electron 开发模式...
    call npx.cmd electron .
    goto :success
)

REM ---------- 打包 ----------
echo [2/4] 同步前端资源...
if not exist "src\vendor\sql-wasm.js" (
    echo 拷贝 sql.js 到 src/vendor...
    if not exist "src\vendor" mkdir src\vendor
    copy /Y "node_modules\sql.js\dist\sql-wasm.js" "src\vendor\"
    copy /Y "node_modules\sql.js\dist\sql-wasm.wasm" "src\vendor\"
)

echo.
echo [3/4] 开始打包（electron-builder）...
echo （首次打包需要下载 NSIS 等工具，约 50MB）
echo.
set ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/
call npx.cmd electron-builder --win --x64 2>&1
if %errorlevel% neq 0 (
    echo.
    echo [错误] 打包失败！
    goto :fail
)

echo.
echo [4/4] 查找安装包...

if exist "dist\记账系统 Setup 1.0.0.exe" (
    echo.
    echo ============================================
    echo   打包成功！
    echo ============================================
    echo.
    echo   安装包位置:
    echo   %CD%\dist\记账系统 Setup 1.0.0.exe
    echo.
    echo   双击安装即可使用
    echo.
    goto :success
) else if exist "dist\*.exe" (
    echo.
    echo   安装包已生成在 dist\ 目录下
    dir /b dist\*.exe
    goto :success
) else (
    echo [错误] 未找到安装包
    goto :fail
)

:fail
echo.
echo ============================================
echo   打包失败，请检查上方错误信息
echo ============================================
exit /b 1

:success
exit /b 0
