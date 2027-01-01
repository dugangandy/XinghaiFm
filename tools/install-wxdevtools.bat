@echo off
rem Download and launch the official WeChat DevTools installer (Windows x64, Stable 2.02.2612020).
rem Source: https://devtools.wxqcloud.qq.com.cn/WechatWebDev/nightly/versions/config.json
setlocal
set "URL=https://devtools.wxqcloud.qq.com.cn/WechatWebDev/release/be1ec64cf6184b0fa64091919793f068/wechat_devtools_2.02.2612020_win32_x64.exe"
set "OUT=%TEMP%\wechat_devtools_2.02.2612020_win32_x64.exe"

echo Downloading WeChat DevTools Stable 2.02.2612020 (Windows x64)...
echo Target: %OUT%
where curl.exe >nul 2>nul
if %errorlevel%==0 (
  curl.exe -L --fail --progress-bar -o "%OUT%" "%URL%"
) else (
  powershell -NoProfile -Command "Invoke-WebRequest -Uri '%URL%' -OutFile '%OUT%'"
)
if errorlevel 1 (
  echo.
  echo Download failed. Check the network or open this URL in a browser:
  echo %URL%
  pause
  exit /b 1
)

echo.
echo Download finished. Launching the installer...
echo If Windows asks for administrator permission or SmartScreen warns, choose Yes / Run anyway.
start "" "%OUT%"
echo Installer launched. Follow the wizard, then sign in with WeChat by scanning the QR code.
pause
