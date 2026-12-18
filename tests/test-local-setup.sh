#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
appimage=${FHONE_TEST_APPIMAGE:-"$root/packages/desktop/dist/fhone-0.0.1-linux-x86_64.AppImage"}
archive=${FHONE_TEST_PLUGIN:-"$root/packages/opencode-plugin/dist/fhone-opencode-plugin-0.0.1.tgz"}

if [[ $# -gt 1 || ( $# -eq 1 && $1 != --check ) ]]; then
  printf 'Usage: %s [--check]\n' "$0" >&2
  exit 2
fi
if [[ ! -x "$appimage" || ! -r "$archive" ]]; then
  printf '%s\n' 'Build the Linux AppImage and OpenCode plugin before running this test.' >&2
  exit 1
fi
appimage=$(realpath -- "$appimage")
if [[ $# -eq 0 && -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]]; then
  printf '%s\n' 'Run from a desktop terminal, or pass --check for an automated test.' >&2
  exit 1
fi

scratch=$(mktemp -d -t fhone-local-setup-XXXXXXXX)
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
(cd "$scratch" && "$appimage" --appimage-extract >/dev/null)
export FHONE_TEST_ELECTRON="$scratch/squashfs-root/fhone-desktop"
export FHONE_TEST_PLUGIN="$archive"
export FHONE_TEST_TMP="$scratch"

cached_opencode="$HOME/.bun/install/cache/@opencode/cli-linux-x64@2.2.6@@@1/bin/opencode"
if [[ -z "${FHONE_TEST_OPENCODE:-}" && -x "$cached_opencode" ]]; then
  export FHONE_TEST_OPENCODE="$cached_opencode"
fi
if [[ $# -eq 1 ]]; then
  env -u WAYLAND_DISPLAY -u WAYLAND_SOCKET FHONE_TEST_MANUAL=0 xvfb-run -a bun tests/opencode-plugin-smoke.ts
else
  FHONE_TEST_MANUAL=1 bun tests/opencode-plugin-smoke.ts
fi
