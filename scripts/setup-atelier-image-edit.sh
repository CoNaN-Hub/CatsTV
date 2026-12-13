#!/bin/sh
# Run after setup-atelier-creative-upscale.sh and staging Atelier's ISNet.
set -eu
runtime=${1:?Specify the Atelier runtime directory}
"$runtime/mflux-venv/bin/python" -m pip --disable-pip-version-check install --target "$runtime/image-tools-libs" --no-deps \
    onnxruntime==1.23.2 flatbuffers==26.12.11 protobuf==7.37.0
expected=351e481e287f345b7fbfd026068cfb9ec0c7f24b440e6501458ebe54a833d1a1
if [ -f "$runtime/lama.onnx" ] && echo "$expected  $runtime/lama.onnx" | shasum -a 256 -c -; then exit 0; fi
file=$(mktemp "$runtime/lama.XXXXXX")
trap 'rm -f "$file"' EXIT
curl --proto '=https' --proto-redir '=https' -fsSL --max-time 240 --retry 2 -o "$file" \
    https://huggingface.co/Carve/LaMa-ONNX/resolve/c3c0c9e468934d62e79c329e35d82dd09ff8c444/lama.onnx
echo "$expected  $file" | shasum -a 256 -c -
mv "$file" "$runtime/lama.onnx"
