#!/usr/bin/env sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if command -v node >/dev/null 2>&1; then
  exec node "$root/packages/setup/cli.mjs" "$@"
fi
if command -v bun >/dev/null 2>&1; then
  exec bun "$root/packages/setup/cli.mjs" "$@"
fi
printf '%s\n' 'Install Node.js 22 or Bun, or use the fhone desktop app.' >&2
exit 1
