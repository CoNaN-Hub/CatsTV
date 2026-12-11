"""Restore Asset Flow's input commit inside the original upload transaction."""
from pathlib import Path


def patch_asset_flow(output: Path):
    path = output / "AssetFlowWorkspace-DJ5ifTbi.js"
    code = path.read_text()
    # The shared edit helper I rejects changes while v holds the upload lock.
    before = 'const u=await Be(e,e.name,crypto.randomUUID(),r,o);f.current&&(I({source:u}),w(null))'
    after = 'const u=await Be(e,e.name,crypto.randomUUID(),r,o);f.current&&(G(t=>({...t,source:u})),w(null))'
    if code.count(before) != 1:
        raise ValueError("The prepared Atelier renderer does not match the Asset Flow upload overlay.")
    path.write_text(code.replace(before, after))
