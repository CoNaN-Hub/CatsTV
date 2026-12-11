from pathlib import Path
import json
import shutil


def patch_terrain(destination, manifest_file):
    terrain = destination / "tools/procedural-terrains"
    document = terrain / "index.html"
    html = document.read_text()
    before, separator, tail = html.partition("<script>\n")
    code, end, after = tail.partition("</script>")
    if not separator or not end or "boot-splash" not in code:
        raise RuntimeError("Expected the terrain editor startup script")
    (terrain / "boot-splash.js").write_text(code)
    document.write_text(before + '<script src="./boot-splash.js"></script>' + after)

    if not manifest_file or not manifest_file.is_file():
        return
    manifest = json.loads(manifest_file.read_text())
    commit = "19be21b72e210851a822cd2b5725b40744206cc0"
    upstream = f"https://raw.githubusercontent.com/ZyFou/ProceduralTerrains/{commit}/public/"
    if manifest.get("commit") != commit or manifest.get("source") != upstream:
        raise RuntimeError("Expected the pinned Procedural Terrains manifest")
    shutil.copyfile(manifest_file, destination / "terrain-manifest.json")
    directory = terrain / "assets"
    for file in directory.glob("*.js"):
        code = file.read_text()
        if upstream not in code:
            continue
        code = code.replace(f'"{upstream}"', f'`${{globalThis.location.origin}}/atelier-tools/terrain-resources/{commit}/`')
        code = code.replace('http://127.0.0.1:41600/terrain-resources/', '${globalThis.location.origin}/atelier-tools/terrain-resources/')
        file.write_text(code)
    for file in directory.glob("*.css"):
        css = file.read_text()
        if "../cursors/" in css:
            file.write_text(css.replace("../cursors/", f"/atelier-tools/terrain-resources/{commit}/cursors/"))
