@echo off
rem Starts the local tela HTTP server (OpenAI-compatible /v1/* API) on 127.0.0.1:8765.
rem Keep this window open while agents are rendering. Press Ctrl+C to stop.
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
echo tela server starting on http://127.0.0.1:8765  (models: %ROOT%\models)
"%ROOT%\bin\tela.exe" serve --checkpoint minimax_h3_hybrid_fl2va_ref2va_b25-49.safetensors --listen 127.0.0.1:8765 %*
echo.
echo tela server stopped.
endlocal
pause
