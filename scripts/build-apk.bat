@echo off
chcp 65001 >nul 2>&1
echo ============================================
echo   记账系统 APK 打包脚本
echo ============================================
echo.

REM ---------- 环境检查 ----------
echo [1/4] 检查构建环境...

where java >nul 2>&1
if %errorlevel% neq 0 (
    echo [错误] 未找到 java，请安装 JDK 17
    echo 下载地址: https://adoptium.net/
    goto :fail
)

REM 检查 JDK 版本（需要 17+）
for /f "tokens=3" %%v in ('java -version 2^>^&1 ^| findstr /i "version"') do set JAVA_VER=%%v
echo   检测到 JDK: %JAVA_VER%
echo   当前 JAVA_HOME: %JAVA_HOME%

if not defined JAVA_HOME (
    echo [警告] JAVA_HOME 未设置，建议设置后重试
)

REM 检查 Android SDK
if defined ANDROID_HOME (
    echo   ANDROID_HOME: %ANDROID_HOME%
) else if defined ANDROID_SDK_ROOT (
    echo   ANDROID_SDK_ROOT: %ANDROID_SDK_ROOT%
) else (
    echo [错误] 未找到 Android SDK
    echo 请安装 Android Studio，或下载 Command-line tools:
    echo   https://developer.android.com/studio
    goto :fail
)

echo.
echo [2/4] 同步前端资源到 Android 工程...
cd /d "%~dp0.."
call npx.cmd cap sync
if %errorlevel% neq 0 (
    echo [错误] cap sync 失败
    goto :fail
)

echo.
echo [3/4] 构建 Debug APK...
cd android
call gradlew.bat assembleDebug 2>&1
if %errorlevel% neq 0 (
    echo.
    echo [错误] Gradle 构建失败！
    echo.
    echo 常见问题：
    echo   1. JDK 版本不对 - 需要 JDK 17，当前用的是 %JAVA_VER%
    echo      下载: https://adoptium.net/
    echo   2. Android SDK 缺失 platform 34
    echo      在 Android Studio SDK Manager 安装 Android 14 (API 34)
    echo   3. Gradle 下载依赖超时
    echo      可尝试配置代理或多: https://www.androiddevtools.cn/
    goto :fail
)

echo.
echo [4/4] 查找 APK 文件...
set APK_PATH=android\app\build\outputs\apk\debug\app-debug.apk

if exist "app\build\outputs\apk\debug\app-debug.apk" (
    echo.
    echo ============================================
    echo   构建成功！
    echo ============================================
    echo.
    echo   APK 位置: %CD%\app\build\outputs\apk\debug\app-debug.apk
    echo   传输到手机即可安装
    echo.
    
    REM 如果有 adb 且设备连接，提示安装
    where adb >nul 2>&1
    if %errorlevel% equ 0 (
        echo   可用 "adb install app\build\outputs\apk\debug\app-debug.apk" 安装到手机
    )
    goto :success
) else (
    echo [错误] 未找到 APK 文件
    goto :fail
)

:fail
echo.
echo ============================================
echo   构建失败，请检查上方错误信息
echo ============================================
exit /b 1

:success
exit /b 0
