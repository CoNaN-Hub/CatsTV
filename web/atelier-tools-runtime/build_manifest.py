#!/usr/bin/env python3
"""Read original renderer registrations and preload arrays to capture the workspace entry points."""
import json
import re
import sys
from pathlib import Path

assets = Path(sys.argv[1])
output = Path(sys.argv[2])
original_root = (assets / "StudioRoot-CM1rLxTZ.js").read_text()
original_toolbox = (assets / "StudioToolboxWorkspace-CS-umNlM.js").read_text()
preloads = json.JSONDecoder().raw_decode(original_toolbox.split("(m.f=", 1)[1])[0]

def read_registry(name):
    records = re.search(rf'{name}=\[(\{{id:.*?\}})\]', original_root)[1]
    return [
        {"id": tool_id, "label": label, "description": description}
        for tool_id, label, description in re.findall(
            r'\{id:"([^"]+)",label:"([^"]+)",description:"([^"]+)"\}', records
        )
    ]

lazy = {}
for workspace in re.finditer(
    r'([\w$]+)=a\.lazy\(\(\)=>g\(\(\)=>import\("\./([^"]+)"\)(?:\.then\([^,]+\))?,__vite__mapDeps\(\[([^\]]+)\]\),import\.meta\.url',
    original_toolbox,
):
    alias, filename, indices = workspace.groups()
    files = [preloads[int(index)][2:] for index in indices.split(",")]
    lazy[alias] = filename, [asset for asset in files if asset.endswith(".css")]

aliases = {
    tool_id: alias
    for alias, tool_id in re.findall(
        r'children:e\.jsx\(([\w$]+),\{[^\n]{0,180}?host:[^\n]{0,70}?s==="([^"]+)"\?o:null',
        original_toolbox
    )
}
aliases.update({"spine-lab": "Uo", "script": "lo", "psd-workbench": "qo"})
excluded = {"product", "instruct", "relight", "blueprint-editor"}
manifest = {}
for category, name, expected_count in [("image", "hN", 21), ("game", "gN", 26)]:
    records = [record for record in read_registry(name) if record["id"] not in excluded]
    assert len(records) == expected_count
    for record in records:
        tool_id = record["id"]
        if tool_id == "image-matte":
            record["label"] = "抠图"
        if tool_id == "edit":
            workspace, styles = "StudioToolboxWorkspace-CS-umNlM.js", ["StudioRoot-_jmBQ3R-.css"]
        else:
            workspace, styles = lazy[aliases[tool_id]]
        manifest[tool_id] = {**record, "category": category, "module": workspace, "styles": styles}

output.write_text("export const tools = " + json.dumps(manifest, ensure_ascii=False, indent=2) + ";\n")
