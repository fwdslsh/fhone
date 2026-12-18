#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'HELP'
Usage: ./setup.command [setup | pair] [--json] [--no-open]

  setup          Start fhone and open browser setup (default)
  pair           Get another code from a running installation
  --json         Print the URL, code, expiry and pairing link as JSON
  --no-open      Print the URL and code without opening the browser
HELP
}

fail() { printf '%s\n' "$*" >&2; exit 1; }

action=setup
format=--instructions
open_browser=true
case "${1:-}" in
  setup|pair) action=$1; shift ;;
esac
while (( $# )); do
  case "$1" in
    --json) format=--json; open_browser=false ;;
    --no-open) open_browser=false ;;
    -h|--help) usage; exit ;;
    *) usage >&2; fail "Unknown option: $1" ;;
  esac
  shift
done

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
cd -- "$root"

command -v docker >/dev/null || fail 'Install Docker with Docker Compose, then run this setup again.'
docker compose version >/dev/null 2>&1 || fail 'Docker Compose is missing. Install or update Docker with the Compose plugin.'
docker info --format '{{.ServerVersion}}' >/dev/null 2>&1 || fail 'Docker is not ready. Start Docker Desktop or your Docker service and check that this user can use it.'

if [[ "$action" == setup ]]; then
  if [[ -z "${FHONE_IMAGE:-}" && -f "$root/fhone-image" ]]; then
    IFS= read -r FHONE_IMAGE < "$root/fhone-image"
    export FHONE_IMAGE
  fi
  if [[ -n "${FHONE_IMAGE:-}" ]]; then
    image_options=(--no-build --pull missing)
  else
    [[ -f "$root/Dockerfile" ]] || fail 'This setup package is missing its image reference. Extract a fresh copy of the package.'
    image_options=(--build)
  fi
  progress=auto
  if [[ "$format" == --instructions ]]; then
    printf 'Starting fhone. The first launch can take a minute.\n' >&2
    progress=quiet
  fi
  docker compose --progress "$progress" up --wait --wait-timeout 60 "${image_options[@]}" fhone >&2 ||
    fail 'fhone did not start. Review the Docker message above. If the port is occupied, retry with FHONE_PORT=4175.'
fi

address=$(docker compose port fhone 4174) || fail 'Start fhone with ./setup.command before requesting a pairing code.'
url="http://localhost:${address##*:}/"
if $open_browser && [[ "$action" == setup && -t 1 ]]; then
  browser=
  if [[ "$OSTYPE" == darwin* ]]; then
    browser=open
  elif command -v xdg-open >/dev/null && [[ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]]; then
    browser=xdg-open
  fi
  if [[ -n "$browser" ]] && setup_url=$(docker compose exec -T fhone bun packages/gateway/src/main.ts pair code --setup-url "$url") &&
      "$browser" "$setup_url" >/dev/null 2>&1; then
    printf 'Continue setup in your browser.\n'
    exit
  fi
fi

docker compose exec -T fhone bun packages/gateway/src/main.ts pair code "$format" "$url"
