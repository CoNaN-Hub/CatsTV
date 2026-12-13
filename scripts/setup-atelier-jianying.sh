#!/bin/sh
# Reuse the Atelier interpreter and image dependencies. No app directories are touched.
set -eu
runtime=${1:?Specify the Atelier runtime directory}
"$runtime/mflux-venv/bin/python" -m pip --disable-pip-version-check install --target "$runtime/jianying-libs" --no-deps \
    pyJianYingDraft==0.3.1 pymediainfo==7.0.1 imageio==2.37.0
