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
bundle="$stage/fhone Setup"
mkdir -p "$bundle/deployment"
cp -p "$root/setup.sh" "$root/Start fhone.command" "$root/Start fhone.cmd" "$root/compose.yaml" "$root/config.standalone.example.yaml" "$bundle/"
cp -p "$root/deployment/preconfigured.compose.yaml" "$bundle/deployment/"
cp -p "$root/LICENSE" "$root/THIRD_PARTY_NOTICES.md" "$bundle/"
cp "$root/deployment/getting-started.md" "$bundle/Start Here.md"
if [[ "$image" == --source ]]; then
  git -C "$root" archive HEAD Dockerfile .dockerignore package.json bun.lock tsconfig.json apps/gateway apps/web packages/protocol |
    tar -xf - -C "$bundle"
else
  printf '%s\n' "$image" > "$bundle/fhone-image"
fi
(cd "$stage" && zip -qr 'fhone Setup.zip' 'fhone Setup')
mv -- "$stage/fhone Setup.zip" "$output"
