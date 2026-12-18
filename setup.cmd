@echo off
where node >nul 2>&1
if not errorlevel 1 (
  node "%~dp0packages\setup\cli.mjs" %*
  exit /b
)
where bun >nul 2>&1
if not errorlevel 1 (
  bun "%~dp0packages\setup\cli.mjs" %*
  exit /b
)
echo Install Node.js 22 or Bun, or use the fhone desktop app. 1>&2
exit /b 1
