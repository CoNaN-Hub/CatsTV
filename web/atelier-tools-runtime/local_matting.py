"""Install and stage the pinned IMG.LY 1.7.0 model used by Atelier's local image cutout."""
import argparse
import hashlib
import json
import re
import shutil
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path


URL = "https://staticimgly.com/@imgly/background-removal-data/1.7.0/dist/"
MANIFEST_SHA256 = "4e2a359d0436f1e55cb0e4e29a1c943f5d86d639ba4f4b5ea874a699b1f742d3"
RESOURCE_NAME = "imgly-1.7.0"
RESOURCES = (
    "/models/isnet_fp16",
    "/onnxruntime-web/ort-wasm-simd-threaded.wasm",
    "/onnxruntime-web/ort-wasm-simd-threaded.mjs",
    "/onnxruntime-web/ort-wasm-simd-threaded.jsep.wasm",
    "/onnxruntime-web/ort-wasm-simd-threaded.jsep.mjs",
)


def model_chunks(manifest):
    if hashlib.sha256(manifest).hexdigest() != MANIFEST_SHA256:
        raise ValueError("IMG.LY 1.7.0 resource manifest checksum mismatch")
    entries = json.loads(manifest)
    result = {}
    for resource in RESOURCES:
        previous_end = 0
        for chunk in entries[resource]["chunks"]:
            name = chunk["name"]
            start, end = chunk["offsets"]
            if not re.fullmatch(r"[0-9a-f]{64}", name) or chunk["hash"] != name:
                raise ValueError("Unexpected IMG.LY chunk identifier")
            if start != previous_end or not start < end <= start + 4 * 1024 * 1024:
                raise ValueError("Unexpected IMG.LY chunk offset")
            size = end - start
            if result.setdefault(name, size) != size:
                raise ValueError("Conflicting IMG.LY chunk lengths")
            previous_end = end
    return result


def verify_chunk(file, digest, size):
    if not file.is_file() or file.stat().st_size != size:
        return False
    return hashlib.sha256(file.read_bytes()).hexdigest() == digest


def download_resource(name, limit, timeout):
    process = subprocess.run([
        "curl", "--fail", "--silent", "--show-error", "--location", "--proto", "=https",
        "--proto-redir", "=https", "--connect-timeout", "12", "--max-time", str(timeout),
        "--retry", "2", "--retry-all-errors", "--max-filesize", str(limit), URL + name,
    ], capture_output=True, check=False)
    if process.returncode:
        detail = process.stderr.decode(errors="replace").strip()
        raise OSError(f"IMG.LY resource download failed: {name} ({detail})")
    return process.stdout


def fetch_chunk(cache, digest, size):
    path = cache / digest
    if verify_chunk(path, digest, size):
        return
    for attempt in range(3):
        data = download_resource(digest, size, timeout=35)
        if len(data) == size and hashlib.sha256(data).hexdigest() == digest:
            break
    else:
        raise ValueError(f"IMG.LY chunk failed verification: {digest}")
    with tempfile.NamedTemporaryFile(dir=cache, delete=False) as temporary:
        temp_path = Path(temporary.name)
    try:
        temp_path.write_bytes(data)
        temp_path.replace(path)
    finally:
        temp_path.unlink(missing_ok=True)


def install_local_matting(cache):
    cache.mkdir(parents=True, exist_ok=True)
    manifest_path = cache / "resources.json"
    if manifest_path.is_file():
        manifest = manifest_path.read_bytes()
    else:
        manifest = download_resource("resources.json", 64 * 1024, timeout=25)
    chunks = model_chunks(manifest)
    with ThreadPoolExecutor(max_workers=6) as workers:
        list(workers.map(lambda item: fetch_chunk(cache, *item), chunks.items()))
    manifest_path.write_bytes(manifest)
    print(f"Verified IMG.LY 1.7.0: {len(chunks)} chunks, {sum(chunks.values()):,} bytes at {cache}")


def patch_collage_subject(output):
    workspace = output / "CollageStudioWorkspace-2rXHNvpc.js"
    if not workspace.is_file():
        return
    code = workspace.read_text(encoding="utf-8")
    old = 'B(`正在通过 AI 提取「${n}」透明前景…`);const i=je(),l=await Rt({sourceUrl:s,subjectClause:"the main foreground object from the reference image",ctx:i}),d='
    new = (
        'B(`正在${z?"通过 AI":"本地"}提取「${n}」透明前景…`);'
        'const l=z?await Rt({sourceUrl:s,subjectClause:"the main foreground object from the reference image",ctx:je()}):'
        '{url:await qe(await nn(t,"subject")),width:o.width,height:o.height},d='
    )
    old_label = "导入 PNG / 自动 AI 去背"
    label = "导入 PNG / 自动去背"
    if code.count(new) == 1 and code.count(label) == 1 and old not in code and old_label not in code:
        return
    if code.count(old) != 1 or code.count(old_label) != 1 or new in code or label in code:
        raise ValueError(f"Unexpected collage cutout source in {workspace.name}")
    workspace.write_text(code.replace(old, new, 1).replace(old_label, label, 1), encoding="utf-8")


def stage_local_matting(destination, cache):
    """Stage verified same-origin assets and switch only the package's pinned default URL."""
    manifest = (cache / "resources.json").read_bytes()
    chunks = model_chunks(manifest)
    for name, size in chunks.items():
        if not verify_chunk(cache / name, name, size):
            raise ValueError(f"Missing or invalid IMG.LY chunk: {name}")

    output = destination / "models" / RESOURCE_NAME
    output.mkdir(parents=True, exist_ok=True)
    for name in chunks:
        shutil.copyfile(cache / name, output / name)
    # Consumers request only these resource keys. Keep matching content-addressed pieces alongside.
    resources = json.loads(manifest)
    (output / "resources.json").write_text(json.dumps({name: resources[name] for name in RESOURCES}), encoding="utf-8")

    runtime_assets = destination / "runtime/assets"
    patch_collage_subject(runtime_assets)
    package = runtime_assets / "index-Dqa_d7OJ.js"
    code = package.read_text(encoding="utf-8")
    old = '.default("https://staticimgly.com/@imgly/background-removal-data/${PACKAGE_VERSION}/dist/")'
    new = f'.default(new URL("../../models/{RESOURCE_NAME}/",import.meta.url).href)'
    ndarray = "Ve(Le())"
    adapter = "({default:catstvMattingArray})"
    if code.count(new) == 1 and code.count(adapter) == 4 and old not in code and ndarray not in code:
        return
    if code.count(old) != 1 or code.count(ndarray) != 4 or new in code or adapter in code:
        raise ValueError(f"Unexpected IMG.LY package source in {package.name}")
    # The package uses only contiguous HWC indexing in its resampler. Its generic ndarray
    # factory generates JS through eval, which is unavailable under the renderer CSP.
    view = (
        "function catstvMattingArray(data,shape){"
        "const columns=shape[1],channels=shape[2];return{data,shape,"
        "get(row,column,channel){return data[(row*columns+column)*channels+channel]},"
        "set(row,column,channel,value){data[(row*columns+column)*channels+channel]=value}"
        "}}\n"
    )
    adapted = code.replace(old, new, 1).replace(ndarray, adapter)
    package.write_text(view + adapted, encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path)
    install_local_matting(parser.parse_args().cache)
