#!/usr/bin/env bash
# Local workspace preview. Keep credentials out of VITE_* and use one data directory.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
workspace="$(dirname "$root")/.local/super-agent-design"
tools="$workspace/toolchain"
if [[ -x "$tools/go/bin/go" ]]; then
  export PATH="$tools/go/bin:$PATH" GOCACHE="$workspace/cache"
  if [[ -d "$workspace/modules/gorm.io" ]]; then export GOMODCACHE="$workspace/modules"; fi
fi
data="$(dirname "$root")/CatsTV-Data"
legacy="$workspace/flow-music-preview/data"
if [[ -z "${CANVAS_BACKEND_DATA_DIR:-}" && ! -e "$data" && -f "$legacy/open_ai_canvas.db" ]]; then
  data="$legacy"
fi
export CANVAS_BACKEND_DATA_DIR="${CANVAS_BACKEND_DATA_DIR:-$data}"
if [[ "${1:-all}" != build ]]; then
  mkdir -p "$CANVAS_BACKEND_DATA_DIR"
  CANVAS_BACKEND_DATA_DIR="$(cd "$CANVAS_BACKEND_DATA_DIR" && pwd -P)"
fi
unset CATSTV_UI_BOOTSTRAP VITE_OWNER_TOKEN VITE_DESKTOP_LAUNCH_TOKEN
export VITE_API_PROXY_TARGET="http://127.0.0.1:18863"
export CATSTV_PREVIEW_OWNER_FILE="$CANVAS_BACKEND_DATA_DIR/agent_owner_token"

mode="${1:-all}"
case "$mode" in
  web|backend|all|build) ;;
  *) echo "Usage: $0 [backend|web|build]" >&2; exit 2 ;;
esac

# Do not silently fall back to the 18 built-ins if the reviewed runtime is missing.
if [[ "$mode" == web || "$mode" == all ]]; then
  runtime="${CATSTV_ATELIER_CREATIVE_DIR:-$(dirname "$root")/.local/atelier-tools}"
  staged="$runtime/renderer-reviewed"
  node "$root/scripts/check-atelier-preview.mjs" "$staged"
  export CATSTV_ATELIER_CREATIVE_DIR="$runtime"
  export CATSTV_ATELIER_REALESRGAN_DIR="${CATSTV_ATELIER_REALESRGAN_DIR:-$runtime/realesrgan}"
  if [[ -z "${CATSTV_ATELIER_YTDLP:-}" && -f "$runtime/bin/yt-dlp.pyz" ]]; then
    export CATSTV_ATELIER_YTDLP="$runtime/bin/yt-dlp.pyz"
    export CATSTV_ATELIER_YTDLP_PYTHON="${CATSTV_ATELIER_YTDLP_PYTHON:-$runtime/mflux-venv/bin/python}"
  fi
  export VITE_ATELIER_RUNTIME_URL=http://127.0.0.1:38958/atelier-tools/index.html
  export VITE_ATELIER_ENABLED_TOOLS=all
fi

# External clients keep this absolute CLI path across preview restarts.
bin="$workspace/catstv-preview"
if [[ "$mode" != web ]]; then
  host="$bin/bin/agent-host"
  if [[ "$(uname)" == Darwin ]]; then host="$bin/Resources/agent-host"; fi
  mkdir -p "$bin/bin/cli" "$host/runtime/bin"
  ln -sfn "$(command -v node)" "$host/runtime/bin/node"
  ln -sfn "$root/agent-host/server.mjs" "$host/server.mjs"
  (cd "$root/backend" && go build -o "$bin/bin/cli/catstv" ./cmd/catstv && go build -tags catstv_preview -o "$bin/bin/preview" ./cmd/preview)
  if [[ "$mode" == build ]]; then exit 0; fi
fi

cleanup() {
  trap - EXIT TERM INT
  for pid in ${web_pid:-} ${tools_pid:-} ${api_pid:-}; do
    kill "$pid" 2>/dev/null || true
  done
  wait || true
}
trap cleanup EXIT
trap 'exit 0' INT TERM
start_tools() {
  node "$root/scripts/serve-atelier-tools.mjs" "$staged" http://127.0.0.1:18862 38958 &
  tools_pid=$!
  for ((i=0; i<60; i++)); do
    kill -0 "$tools_pid" 2>/dev/null || break
    if curl -fs --max-time 1 --noproxy '*' "$VITE_ATELIER_RUNTIME_URL" >/dev/null; then
      sleep .15
      kill -0 "$tools_pid" 2>/dev/null && return
    fi
    sleep .1
  done
  echo "本机工具服务启动失败，请检查端口 38958 和工具包。" >&2
  exit 1
}
if [[ "$mode" != backend ]]; then start_tools; fi
if [[ "$mode" != web ]]; then
  cd "$root/backend"
  "$bin/bin/preview" &
  api_pid=$!
fi
if [[ "$mode" != backend ]]; then
  cd "$root/web"
  node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 18862 --strictPort &
  web_pid=$!
fi
delay=1
started=$SECONDS
while true; do
  sleep 2
  if [[ -n "${web_pid:-}" ]] && ! kill -0 "$web_pid" 2>/dev/null; then exit 1; fi
  if [[ -n "${tools_pid:-}" ]] && ! kill -0 "$tools_pid" 2>/dev/null; then
    echo "正在重新启动本机工具服务" >&2
    start_tools
  fi
  if [[ -n "${api_pid:-}" ]] && ! kill -0 "$api_pid" 2>/dev/null; then
    if (( SECONDS - started >= 30 )); then delay=1; fi
    echo "Backend exited, restarting in ${delay}s" >&2
    sleep "$delay"
    if (( delay < 16 )); then delay=$((delay * 2)); fi
    started=$SECONDS
    (cd "$root/backend" && exec "$bin/bin/preview") &
    api_pid=$!
  fi
done
