#!/usr/bin/env python3
"""Stage only the extracted workspace closure, with the renderer serving no original app shell."""
import os
import shutil
import sys
import subprocess
from pathlib import Path

sys.dont_write_bytecode = True

from local_matting import stage_local_matting
from patch_browser_media import apply_browser_media
from patch_media_download import patch_media_download
from patch_terrain import patch_terrain
from patch_frame_tween import patch_frame_tween
from patch_asset_gallery import patch_asset_gallery
from patch_asset_flow import patch_asset_flow
from patch_workbench_brand import patch_workbench_brand

runtime_source = Path(__file__).resolve().parent
source = Path(sys.argv[1]).resolve()
destination = Path(sys.argv[2]).resolve()
destination.mkdir(parents=True, exist_ok=True)
output = destination / "runtime" / "assets"
output.mkdir(parents=True, exist_ok=True)
for file in ("index.html", "frame.css", "workbench-header.css", "workbench-header.js", "mount.js", "tools.js", "script-generation.js"):
    shutil.copyfile(runtime_source / file, destination / file)
subprocess.run([
    "node", str(runtime_source / "bundle_browser_media.mjs"), str(destination / "browser-media.js"),
], cwd=runtime_source, check=True)
for file in (runtime_source / "asset-closure.txt").read_text().splitlines():
    if Path(file).name != file:
        raise RuntimeError("Expected flat renderer paths")
    shutil.copyfile(source / "assets" / file, output / file)
subprocess.run([
    sys.executable, str(runtime_source.parent / "src/pages/tools/atelier-ai/renderer-overlay.py"), str(destination),
], check=True)
apply_browser_media(output)
patch_media_download(output)
patch_frame_tween(output)
patch_asset_gallery(output)
patch_asset_flow(output)
patch_workbench_brand(output)
matting_cache = os.environ.get("CATSTV_ATELIER_MATTING_CACHE")
if matting_cache:
    stage_local_matting(destination, Path(matting_cache).resolve())
terrain = Path("tools", "procedural-terrains")
shutil.copytree(source / terrain, destination / terrain, dirs_exist_ok=True)
terrain_manifest = Path(sys.argv[3]) if len(sys.argv) > 3 else None
patch_terrain(destination, terrain_manifest)
shutil.copyfile(runtime_source.parent / "public/logo.svg", destination / "logo.svg")
for name in ("brand-logo.png", "doodle-cursor.svg"):
    shutil.copyfile(source / name, destination / name)
for name in ("licenses",):
    shutil.copytree(source / name, destination / name, dirs_exist_ok=True)
