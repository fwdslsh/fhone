@echo off
setlocal
pushd "%~dp0" || exit /b 1

docker compose version >nul 2>&1 || goto docker_missing
docker info --format "{{.ServerVersion}}" >nul 2>&1 || goto docker_stopped

if not defined FHONE_IMAGE if exist fhone-image set /p FHONE_IMAGE=<fhone-image
echo Starting fhone. The first launch can take a minute.
if defined FHONE_IMAGE (
  docker compose --progress quiet up --wait --wait-timeout 60 --no-build --pull missing converse
) else (
  docker compose --progress quiet up --wait --wait-timeout 60 --build converse
)
if errorlevel 1 goto failed

set "fhone_port="
for /f "tokens=2 delims=:" %%P in ('docker compose port converse 4174') do set "fhone_port=%%P"
if not defined fhone_port goto failed
set "fhone_url=http://localhost:%fhone_port%/"
set "fhone_setup_url="
for /f "delims=" %%U in ('docker compose exec -T converse bun apps/gateway/src/main.ts pair code --setup-url "%fhone_url%"') do set "fhone_setup_url=%%U"
if defined fhone_setup_url (
  start "" "%fhone_setup_url%"
  if not errorlevel 1 (
    popd
    exit /b 0
  )
)
docker compose exec -T converse bun apps/gateway/src/main.ts pair code --instructions "%fhone_url%"
if errorlevel 1 goto failed
pause
popd
exit /b 0

:docker_missing
echo Install Docker Desktop, then open Start fhone again.
goto close_error

:docker_stopped
echo Start Docker Desktop and wait for it to finish starting, then try again.
goto close_error

:failed
echo fhone could not start. Review the Docker message above.

:close_error
pause
popd
exit /b 1
