#!/usr/bin/env bash
# Omni launcher (macOS / Linux) — the counterpart of start.bat.
#
#   ./start.sh            the real desktop app (Electron window, tray, summon key)
#   ./start.sh web        UI preview in a browser (developer mode, hot reload)
#   ./start.sh prod       UI preview of the production build
#   ./start.sh check      verify the toolchain and exit
#
# The default is the desktop app on purpose: this is a desktop product whose interface
# happens to be written in web technology. The browser preview is a developer tool.
set -euo pipefail
cd "$(dirname "$0")"

MODE="${1:-desktop}"
DEV_PORT=4726
PREVIEW_PORT=4727

echo
echo "  Omni - launcher"
echo "  ---------------------------------------------"
echo "  mode: $MODE"
echo

if ! command -v node >/dev/null 2>&1; then
  echo "  [x] Node.js is not on PATH. Install Node 22 or newer from https://nodejs.org"
  exit 1
fi
echo "  [ok] node $(node -v)"

if ! command -v pnpm >/dev/null 2>&1; then
  echo "  [..] pnpm not found - enabling it through corepack..."
  corepack enable >/dev/null 2>&1 || true
  if ! command -v pnpm >/dev/null 2>&1; then
    echo "  [..] installing pnpm globally..."
    npm install -g pnpm@12.11.2
  fi
fi
echo "  [ok] pnpm $(pnpm -v)"

ELECTRON_BIN=""
resolve_electron() {
  if [ -n "${OMNI_ELECTRON:-}" ] && [ -e "${OMNI_ELECTRON}" ]; then ELECTRON_BIN="$OMNI_ELECTRON"; return; fi
  for candidate in node_modules/electron/dist/electron node_modules/electron/dist/Electron.app/Contents/MacOS/Electron; do
    [ -e "$candidate" ] && { ELECTRON_BIN="$candidate"; return; }
  done
}

if [ ! -d node_modules ]; then
  echo "  [..] installing dependencies (first run)..."
  pnpm install
else
  echo "  [ok] dependencies present"
fi

resolve_electron
if [ "$MODE" = check ]; then
  if [ -n "$ELECTRON_BIN" ]; then
    echo "  [ok] Electron: $ELECTRON_BIN"
  else
    echo "  [..] Electron is not installed - ./start.sh will offer to install it,"
    echo "       ./start.sh web previews the interface without it."
  fi
  echo
  echo "  [ok] toolchain looks good."
  exit 0
fi

port_busy() {
  if command -v lsof >/dev/null 2>&1; then lsof -i ":$1" -sTCP:LISTEN >/dev/null 2>&1; else return 1; fi
}

open_when_ready() {
  local url="$1"
  (
    for _ in $(seq 1 40); do
      if curl -sf -o /dev/null "$url" 2>/dev/null; then break; fi
      sleep 0.5
    done
    if command -v open >/dev/null 2>&1; then open "$url"
    elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$url"
    else echo "  Open $url in your browser."
    fi
  ) &
}

case "$MODE" in
  prod)
    if port_busy "$PREVIEW_PORT"; then echo "  [x] port $PREVIEW_PORT is busy."; exit 1; fi
    echo "  [..] building for production..."
    pnpm build
    echo "  [..] starting the preview server on http://127.0.0.1:$PREVIEW_PORT"
    open_when_ready "http://127.0.0.1:$PREVIEW_PORT/"
    pnpm preview
    ;;
  desktop)
    resolve_electron
    if [ -z "$ELECTRON_BIN" ]; then
      echo
      echo "  [x] The desktop window needs Electron, and its binary is not installed."
      echo "      The interface is web technology; the window, tray, global key and OS"
      echo "      keychain come from Electron."
      echo
      printf "      Install Electron now? [y/N] "
      read -r answer || answer=n
      case "$answer" in
        y|Y)
          pnpm add -D electron || { echo "  [x] Electron could not be installed."; exit 1; }
          resolve_electron
          ;;
        *)
          echo "  [..] falling back to the browser preview (no tray, no global key)."
          MODE=web
          ;;
      esac
    fi
    if [ "$MODE" = desktop ]; then
      [ -f dist/index.html ] || { echo "  [..] no production build yet - building one first..."; pnpm build; }
      echo "  [..] opening the Omni desktop window..."
      # Load the production build, not a dev server that may not be running.
      export OMNI_LOAD_BUILD=1
      if [ -x node_modules/.bin/electron ]; then pnpm desktop; else "$ELECTRON_BIN" --no-sandbox electron/main.cjs; fi
    fi
    ;;
  web | dev | *)
    if port_busy "$DEV_PORT"; then echo "  [x] port $DEV_PORT is busy. Close the other Omni window."; exit 1; fi
    echo "  [..] starting the dev server on http://127.0.0.1:$DEV_PORT"
    echo "       the browser opens as soon as it answers; Ctrl-C to stop."
    open_when_ready "http://127.0.0.1:$DEV_PORT/"
    pnpm dev
    ;;
esac
