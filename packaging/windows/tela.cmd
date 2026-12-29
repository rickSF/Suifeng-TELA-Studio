@echo off
rem Portable wrapper: runs tela with this bundle's models, cache and output folder.
rem Usage examples:
rem   tela.cmd doctor
rem   tela.cmd render --checkpoint <file> --prompt "..." -o output\test.png
rem   tela.cmd serve --listen 127.0.0.1:8765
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
"%ROOT%\bin\tela.exe" %*
endlocal & exit /b %ERRORLEVEL%
