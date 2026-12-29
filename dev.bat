@echo off
cd /d "%~dp0"
set "CARGO_TARGET_DIR=%CD%\src-tauri\target"
echo Starting TELA Studio (Hot Reload Dev Mode)...
call pnpm tauri:dev
if errorlevel 1 pause
rem Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
