#!/bin/sh
# Install the Apple Silicon inference runtime and a pinned quantized FLUX.2 Klein 4B snapshot.
set -eu

if [ "$(uname -s)" != Darwin ] || [ "$(uname -m)" != arm64 ] || [ "$#" -ne 1 ]; then
    echo "Usage on Apple Silicon: sh scripts/setup-atelier-creative-upscale.sh <runtime-directory>" >&2
    exit 2
fi

runtime_dir=$1
python_bin=${BEEFTV_ATELIER_PYTHON:-python3}
mkdir -p "$runtime_dir"
if [ ! -x "$runtime_dir/mflux-venv/bin/python" ]; then
    "$python_bin" -m venv "$runtime_dir/mflux-venv"
fi
if ! "$runtime_dir/mflux-venv/bin/python" -c 'from importlib.metadata import version; assert version("mflux") == "0.24.0"' 2>/dev/null; then
    "$runtime_dir/mflux-venv/bin/python" -m pip --disable-pip-version-check install 'mflux==0.24.0'
fi

HF_HOME="$runtime_dir/hub" HF_HUB_DISABLE_TELEMETRY=1 \
    "$runtime_dir/mflux-venv/bin/hf" download mlx-community/flux2-klein-4b-4bit \
    --revision 860e87183ceb29e39627c0612ebd66d8ea66e68c \
    --local-dir "$runtime_dir/flux2-klein-4b-4bit" \
    --include 'text_encoder/*' --include 'tokenizer/*' --include 'transformer/*' --include 'vae/*' --include README.md
