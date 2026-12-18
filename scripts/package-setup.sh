#!/usr/bin/env bash
set -euo pipefail

image=${1:-}
output=${2:-}
if [[ ( "$image" != --source && ! "$image" =~ ^[[:alnum:]][[:alnum:]._:/@-]+$ ) || "$output" != *.zip || $# != 2 ]]; then
  printf 'Usage: %s {REGISTRY/FHONE:VERSION | --source} OUTPUT.zip\n' "$0" >&2
  exit 2
fi

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
bundle="$stage/fhone-setup"
mkdir -p "$bundle/docs" "$bundle/packages/setup" "$bundle/packages/kde"
cp -p "$root/setup.sh" "$root/setup.cmd" "$root/compose.yaml" "$bundle/"
cp -p "$root/packages/setup/"*.mjs "$bundle/packages/setup/"
cp -R "$root/packages/kde/package" "$bundle/packages/kde/"
plugin="$root/packages/opencode-plugin/dist/fhone-opencode-plugin"
if [[ -d "$plugin" ]]; then
  mkdir -p "$bundle/packages/opencode-plugin/dist"
  cp -R "$plugin" "$bundle/packages/opencode-plugin/dist/"
fi
cp -p "$root/LICENSE" "$bundle/"
printf '# fhone setup\n\nFollow the [setup guide](docs/setup.md) to start a gateway and pair a device.\n' > "$bundle/README.md"
cp -p "$root/docs/"{setup,deployment,clients,desktop-testing,licenses}.md "$bundle/docs/"
if [[ "$image" == --source ]]; then
  git -C "$root" archive HEAD Dockerfile .dockerignore package.json bun.lock tsconfig.json packages/gateway packages/web packages/protocol |
    tar -xf - -C "$bundle"
else
  printf '%s\n' "$image" > "$bundle/fhone-image"
fi
(cd "$stage" && zip -qr fhone-setup.zip fhone-setup)
mv -- "$stage/fhone-setup.zip" "$output"
