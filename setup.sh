#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'HELP'
Usage: ./setup.sh [setup | pair] [--json] [--no-open] [--config FILE]

  setup          Start fhone and open browser setup (default)
  pair           Get another code from a running installation
  --json         Print the URL, code, expiry and pairing link as JSON
  --no-open      Print the URL without opening the browser
  --config FILE  Start with an existing fhone YAML configuration
HELP
}

fail() { printf '%s\n' "$*" >&2; exit 1; }

action=setup
format=--instructions
open_browser=true
config_path=
case "${1:-}" in
  setup|pair) action=$1; shift ;;
esac
while (( $# )); do
  case "$1" in
    --json) format=--json; open_browser=false ;;
    --no-open) open_browser=false ;;
    --config)
      [[ $# -ge 2 && -f "$2" ]] || fail 'Give --config the path to an existing fhone YAML file.'
      config_path=$2
      shift ;;
    -h|--help) usage; exit ;;
    *) usage >&2; fail "Unknown option: $1" ;;
  esac
  shift
done

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
compose=(docker compose --project-directory "$root" -f "$root/compose.yaml")
if [[ -n "$config_path" ]]; then
  config_dir=$(cd -- "$(dirname -- "$config_path")" && pwd)
  export FHONE_CONFIG="$config_dir/$(basename -- "$config_path")"
  compose+=(-f "$root/deployment/preconfigured.compose.yaml")
fi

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
  "${compose[@]}" --progress "$progress" up --wait --wait-timeout 60 "${image_options[@]}" converse >&2 ||
    fail 'fhone did not start. Review the Docker message above. If the port is occupied, retry with FHONE_PORT=4175.'
fi

address=$("${compose[@]}" port converse 4174) || fail 'Start fhone with ./setup.sh before requesting a pairing code.'
url="http://localhost:${address##*:}/"
if $open_browser && [[ "$action" == setup && -t 1 ]]; then
  browser=
  if [[ "$OSTYPE" == darwin* ]]; then
    browser=open
  elif command -v xdg-open >/dev/null && [[ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]]; then
    browser=xdg-open
  fi
  if [[ -n "$browser" ]] && setup_url=$("${compose[@]}" exec -T converse bun apps/gateway/src/main.ts pair code --setup-url "$url") &&
      "$browser" "$setup_url" >/dev/null 2>&1; then
    printf 'Continue setup in your browser.\n'
    exit
  fi
fi

"${compose[@]}" exec -T converse bun apps/gateway/src/main.ts pair code "$format" "$url"
