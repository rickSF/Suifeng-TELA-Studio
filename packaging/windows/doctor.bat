@echo off
rem Environment self-check: GPU, runtime, models, ffmpeg.
setlocal
set "ROOT=%~dp0"
set "ROOT=%ROOT:~0,-1%"
set "TELA_MODELS=%ROOT%\models"
set "TELA_CACHE=%ROOT%\cache"
set "TELA_OUTPUT_DIR=%ROOT%\output"
set "TELA_SPILL_DIR=%ROOT%\cache\spill"
set "COMFYUI_MODELS=off"
if not exist "%ROOT%\cache\spill" mkdir "%ROOT%\cache\spill"
set "PATH=%ROOT%\bin;%ROOT%\ffmpeg;%PATH%"
"%ROOT%\bin\tela.exe" doctor %*
echo.
echo exit code: %ERRORLEVEL%   (0 = OK)
endlocal
pause
