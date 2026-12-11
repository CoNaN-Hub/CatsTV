#!/usr/bin/env python3
import collections
import json
import re
import sys
from pathlib import Path

runtime_source = Path(__file__).resolve().parent
root = Path(sys.argv[1])
assets = root / "assets"
manifest = json.JSONDecoder().raw_decode((runtime_source / "tools.js").read_text().split(" = ", 1)[1])[0]
entry = {
    "main-CPyy-c4P.css",
    "StudioRoot-_jmBQ3R-.css",
    "react-vendor-Zy2M2TkC.js",
    "GenerationRunner-CPwq17lj.js",
    "ScriptWriterPanel-CtZTkGuS.js",
    "ScriptWriterPanel-CRbxtGYd.css",
    "Lightbox-B4PqUXw-.js",
    "Lightbox-CA_KlMf4.css",
    "SimpleVideoPlayer-B-BWQeS7.css",
}
for item in manifest.values():
    entry.add(item["module"])
    entry.update(item["styles"])

static_imports = re.compile(r'(?:\bfrom\s*|\bimport\s*)["\']\./([^"\']+)["\']')
dynamic_imports = re.compile(r'\bimport\(\s*["\']\./([^"\']+)["\']')
asset_urls = re.compile(r'\bnew URL\(\s*["\'](?:\./)?(?!https?:)([^"\']+)["\']\s*,\s*import\.meta\.url')
css_urls = re.compile(r'url\(["\']?(?:\./)?([a-zA-Z0-9_-][^)"\']*)["\']?\)')
shared_chunks = {"main-Br84OTV5.js", "StudioRoot-CM1rLxTZ.js", "StudioToolboxWorkspace-CS-umNlM.js", "App-Cofg8yLD.js"}

def collect(pattern):
    seen = set()
    pending = collections.deque(entry)
    while pending:
        file = pending.popleft()
        if len(file) > 150 or ":" in file or file in seen or not (assets / file).is_file():
            continue
        seen.add(file)
        if file.endswith(".css"):
            pending.extend(css_urls.findall((assets / file).read_text()))
        elif file.endswith(".js"):
            source = (assets / file).read_text()
            pending.extend(static_imports.findall(source))
            pending.extend(asset_urls.findall(source))
            if pattern == "full" or pattern == "selected" and file not in shared_chunks:
                pending.extend(dynamic_imports.findall(source))
                if file.startswith("TerrainEditor"):
                    pending.extend(re.findall(r'["\']\./([^"\']+\.css)["\']', source))
    return seen

for pattern in ("static", "selected", "full"):
    selected = collect(pattern)
    print(pattern, len(selected), f"{sum((assets / file).stat().st_size for file in selected) / 1024**2:.2f} MiB")
    if pattern == "selected":
        (runtime_source / "asset-closure.txt").write_text("\n".join(sorted(selected)) + "\n")
print("terrain", f"{sum(file.stat().st_size for file in (root / 'tools' / 'procedural-terrains').rglob('*') if file.is_file()) / 1024**2:.2f} MiB")
