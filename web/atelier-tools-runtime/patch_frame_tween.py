"""Allow the locked Atelier 1.3.0 frame import to commit its selected frame."""
from pathlib import Path


WORKSPACE = "FrameTweenWorkspace-Dk6TlNZl.js"
ORIGINAL = "m.current&&(H({[a]:b}),f(null))"
PATCHED = "m.current&&(L(s=>({...s,[a]:b})),f(null))"


def patch_frame_tween(output: Path) -> None:
    workspace = output / WORKSPACE
    source = workspace.read_text(encoding="utf-8")
    if source.count(PATCHED) == 1 and ORIGINAL not in source:
        return
    if source.count(ORIGINAL) != 1 or PATCHED in source:
        raise RuntimeError(f"Unexpected frame import code in {workspace.name}")
    # H protects manual controls during processing. The completed import owns this update.
    workspace.write_text(source.replace(ORIGINAL, PATCHED, 1), encoding="utf-8")
