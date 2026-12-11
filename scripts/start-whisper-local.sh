#!/usr/bin/env bash
# Local whisper.cpp server for timeline subtitle transcription.
# Use a separate listener per model so existing requests are unaffected by UI selection.
# Set CANVAS_WHISPER_BASE_URL and CANVAS_WHISPER_SMALL_BASE_URL in the Go backend
# to the respective listener origins.
#
# Usage:
#   scripts/start-whisper-local.sh            # base model, port 8082
#   WHISPER_MODEL=ggml-small.bin WHISPER_PORT=8083 scripts/start-whisper-local.sh
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$(pwd)"

MODEL_NAME="${WHISPER_MODEL:-ggml-base.bin}"
MODEL_DIR="${ROOT}/.local/whisper-models"
MODEL_PATH="${MODEL_DIR}/${MODEL_NAME}"
HOST="${WHISPER_HOST:-127.0.0.1}"
PORT="${WHISPER_PORT:-8082}"
THREADS="${WHISPER_THREADS:-4}"
SERVER="${ROOT}/.local/whisper-runtime/bin/whisper-server"

if [ ! -x "${SERVER}" ]; then
  if ! SERVER="$(command -v whisper-server)"; then
    echo "whisper-server not found in the project or on PATH." >&2
    exit 1
  fi
fi

mkdir -p "${MODEL_DIR}"

if [ ! -f "${MODEL_PATH}" ]; then
  echo "Model ${MODEL_NAME} not found at ${MODEL_PATH}" >&2
  echo "Download it first, e.g.:" >&2
  echo "  curl -fL -o ${MODEL_PATH} https://aifasthub.com/ggerganov/whisper.cpp/resolve/main/${MODEL_NAME}" >&2
  echo "(aifasthub mirrors huggingface.co/ggerganov/whisper.cpp for CN networks)" >&2
  exit 1
fi

echo "Starting whisper-server: model=${MODEL_NAME} host=${HOST} port=${PORT}"
exec "${SERVER}" -m "${MODEL_PATH}" --host "${HOST}" --port "${PORT}" --threads "${THREADS}" -l auto
