"""Forward original Atelier material selections through the Cat’s TV frame port."""
from pathlib import Path


def patch_asset_gallery(output: Path):
    path = output / "StudioRoot-CM1rLxTZ.js"
    code = path.read_text()
    patches = (
        (
            'function xT(e,t){const n=new Map(e.map(r=>[r.id,r]));'
            'return tse(e.filter(r=>r.settings?.mediaType!=="audio"&&r.previewType!=="audio"),"").filter(r=>r.kind===t).map(r=>',
            'function xT(e,t){const n=new Map(e.map(r=>[r.id,r]));'
            'const beefItems=e.filter(r=>r._catstvSource?.kind===t).map(r=>({id:r.id,name:r._catstvSource.name,'
            'kind:t,thumbnail:r.thumbnailUrl,assetId:r._assetId,node:r}));'
            'return beefItems.concat(tse(e.filter(r=>!r._catstvSource&&r.settings?.mediaType!=="audio"&&r.previewType!=="audio"),"")'
            '.filter(r=>r.kind===t).map(r=>',
        ),
        (
            '||yR(s),node:s}})}function vT(e)',
            '||yR(s),node:s}}))}function vT(e)',
        ),
        (
            'async function rse(e){const t=e.history,n=e.node;let r=t?',
            'async function rse(e){const t=e.history,n=e.node;'
            'if(n?._catstvSource&&globalThis.__catstvAtelierReadAsset){'
            'return globalThis.__catstvAtelierReadAsset(n._catstvSource.id)}let r=t?',
        ),
        (
            'className:"sg-media-unavailable",children:u("正在准备缩略图…")})}function Bd',
            'className:"sg-media-unavailable",children:u(e.id?.startsWith("catstv-material-")'
            '?"选择后读取原图":"正在准备缩略图…")})}function Bd',
        ),
    )
    for before, after in patches:
        if code.count(before) != 1:
            raise ValueError("The prepared Atelier renderer does not match the asset gallery overlay.")
        code = code.replace(before, after)
    path.write_text(code)

    # These pickers now show Cat’s TV library entries through getCanvasNodes.
    for component in (
        "AssetFlow", "CharacterActions", "EightDirections", "FrameTween", "FreeSequence",
        "GameImageProcess", "GifMerge", "Hd2dCharacter", "ImageMatte", "LayerComposer",
        "LocalEdit", "MapBorderExpand", "MapStitch", "PixelCharacter", "PixelOptimize",
        "SpineLab", "SpriteSheetAdjust", "StarterCharacter", "TileAdjust", "VideoFrames",
    ):
        picker, = output.glob(f"{component}Workspace-*.js")
        code = picker.read_text()
        if code.count('"当前画布"') != 1:
            raise ValueError(f"Could not identify the material tab in {picker.name}.")
        picker.write_text(code.replace('"当前画布"', '"Cat’s TV 素材库"'))
    picker, = output.glob("StudioMotionAssetPicker-*.js")
    code = picker.read_text()
    if code.count('"当前画布"') != 1:
        raise ValueError(f"Could not identify the material tab in {picker.name}.")
    picker.write_text(code.replace('"当前画布"', '"Cat’s TV 素材库"'))

    optimizer, = output.glob("Hd2dOptimizeWorkspace-*.js")
    code = optimizer.read_text()
    for before, after in (
        ('s("发送到画布")', 's("存到素材库")'),
        ('"优化模型已发送到画布。"', '"模型已存到素材库，可在导演台导入。"'),
    ):
        if code.count(before) != 1:
            raise ValueError("Could not identify the GLB delivery action.")
        code = code.replace(before, after)
    optimizer.write_text(code)
