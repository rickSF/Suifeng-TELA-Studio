@echo off
rem Launches TELA Studio (new main UI) with models/cache/output inside this bundle.
setlocal
set "ROOT=%~dp0"
set "ROOT=%ROOT:~0,-1%"
if not exist "%ROOT%\TelaStudio.exe" (
  echo TelaStudio.exe not found under "%ROOT%".
  pause
  exit /b 1
)
set "TELA_STUDIO_ROOT=%ROOT%"
set "TELA_MODELS=%ROOT%\models"
set "TELA_CACHE=%ROOT%\cache"
set "TELA_SPILL_DIR=%ROOT%\cache\spill"
set "TELA_FFMPEG=%ROOT%\ffmpeg\ffmpeg.exe"
set "COMFYUI_MODELS=off"
if not exist "%ROOT%\cache\spill" mkdir "%ROOT%\cache\spill"
set "PATH=%ROOT%\bin;%ROOT%\ffmpeg;%PATH%"
if /i "%~1"=="--kit-smoke" (
  start "" /wait "%ROOT%\TelaStudio.exe" --kit-smoke
  if errorlevel 1 exit /b 1
  exit /b 0
)
start "" "%ROOT%\TelaStudio.exe"
endlocal