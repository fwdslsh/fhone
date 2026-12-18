#!/usr/bin/env bash
set -euo pipefail

temporary=$(mktemp -d)
gateway_pid=
widget_pid=
cleanup() {
  [[ -z "$widget_pid" ]] || kill -- "-$widget_pid" 2>/dev/null || true
  [[ -z "$gateway_pid" ]] || kill "$gateway_pid" 2>/dev/null || true
  [[ -z "$widget_pid" ]] || wait "$widget_pid" 2>/dev/null || true
  [[ -z "$gateway_pid" ]] || wait "$gateway_pid" 2>/dev/null || true
  for ((attempt = 0; attempt < 10; attempt++)); do
    if rm -rf -- "$temporary" 2>/dev/null; then return; fi
    sleep .15
  done
  rm -rf -- "$temporary"
}
trap cleanup EXIT

mkdir -m 700 "$temporary/run"
export XDG_DATA_HOME="$temporary/data"
export XDG_CONFIG_HOME="$temporary/config"
export XDG_CACHE_HOME="$temporary/cache"
export XDG_RUNTIME_DIR="$temporary/run"
export QT_QPA_PLATFORM=offscreen
export QTWEBENGINE_REMOTE_DEBUGGING=127.0.0.1:9322
export QTWEBENGINE_CHROMIUM_FLAGS=--use-fake-device-for-media-stream
export ALSA_CONFIG_PATH="$temporary/alsa.conf"
printf 'pcm.!default { type null }\n' >"$ALSA_CONFIG_PATH"

bun scripts/browser-server.ts >"$temporary/gateway.log" 2>&1 &
gateway_pid=$!
cp -R ./apps/kde/package "$temporary/package"
sed -i 's|http://localhost:4174/|http://localhost:4184/|g' "$temporary/package/contents/config/main.xml"
kpackagetool6 --type Plasma/Applet --install "$temporary/package"
setsid dbus-run-session -- plasmawindowed dev.fwdslsh.portableassistant >"$temporary/widget.log" 2>&1 &
widget_pid=$!
for ((attempt = 0; attempt < 50; attempt++)); do
  if curl -fs http://127.0.0.1:9322/json/list | rg -q ':4184'; then break; fi
  sleep .15
done
if ! timeout 38s bun scripts/kde-smoke.ts; then
  cat "$temporary/gateway.log" "$temporary/widget.log"
  exit 1
fi
