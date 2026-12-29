@echo off
setlocal
set "find=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe"
for /f "usebackq delims=" %%i in (`"%find%" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "tools=%%i"
if not defined tools exit /b 1
call "%tools%\VC\Auxiliary\Build\vcvars64.bat" >nul || exit /b 1
cd /d "%~dp0"
cl /nologo /utf-8 /O1 /W4 /WX /MT /GS /guard:cf /Fo:"%TEMP%\otp-store.obj" /Fe:"%~1" store.c user32.lib crypt32.lib /link /guard:cf /subsystem:console || exit /b 1
