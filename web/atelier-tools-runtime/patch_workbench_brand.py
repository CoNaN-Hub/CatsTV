"""Localize visible workbench wording without renaming any runtime contract."""
from pathlib import Path

TOOL_COPY = {
    "FormFillWorkspace-1tcbJbKB.js": (
        ("容器形态 (Form)", "容器形态"),
        ("填充内容 (Fill)", "填充内容"),
        ("文字排版 (Typography)", "文字排版"),
        ("物理材质 (Material)", "物理材质"),
    ),
    "StickerMakerWorkspace-ByU9UMzD.js": (("打印拼版 (Sheet)", "打印拼版"),),
    "ImageMatteWorkspace-CoNf6AWs.js": (("抠图去背", "抠图"),),
    "StudioLayerSplitWorkspace-zdhx97ox.js": (
        ('o("还没有匹配的图层"):o("图层拆分")', 'o("还没有匹配的图层"):o("请添加需要拆分的图片")'),
    ),
}

RENDER_COPY = {
    **TOOL_COPY,
    "AgentConnectionDialog-DCN_vNfK.js": (
        ('children:"Atelier"', 'children:"Cat‘s TV"'),
        ('src:Ce,alt:"",draggable:!1', 'src:"/atelier-tools/logo.svg",alt:"",draggable:!1'),
        ("ATELIER · MCP", "画布 · MCP"),
        ("了解 Atelier MCP", "了解画布 MCP"),
        ("里使用 Atelier", "里连接本地画布"),
        ("连接本机 Atelier。", "连接本机画布。"),
        ("连接 Atelier 画布", "连接本地画布"),
        ("在运行 Atelier 的这台 Windows 电脑上", "在运行画布的这台 Windows 电脑上"),
        ("把 Atelier 接入 WorkBuddy", "把本地画布接入 WorkBuddy"),
        ("调用 Atelier 的模型", "调用画布当前配置的模型"),
        ("并通过 Atelier 继续创作", "并在画布中继续创作"),
        ("智能体连接到 Atelier", "智能体连接到本地画布"),
        ("保持 Atelier 与目标画布打开", "保持工作台与目标画布打开"),
    ),
    "App-Cofg8yLD.js": (('"Qiaodoumayi Atelier"', '"Cat‘s TV"'),),
    "StudioRoot-CM1rLxTZ.js": (
        ('"Qiaodoumayi Atelier"', '"Cat‘s TV"'),
        ('"Atelier 1.3"', '"Cat‘s TV"'),
        ("ATELIER / STUDIO", "Cat‘s TV / STUDIO"),
        ("ATELIER / APPEARANCE", "Cat‘s TV / APPEARANCE"),
        ("Atelier Bridge（", "画布桥接（"),
        ("装入 Atelier Bridge", "装入画布桥接组件"),
        ('"Atelier 工作区"', '"Cat‘s TV 工作区"'),
        ("默认保存到文档中的 Atelier 工作区", "默认保存到文档中的工作区"),
        ("请先在 Atelier 内置浏览器登录 Gemini", "请先在内置浏览器登录 Gemini"),
        ("发现 Atelier 工具页的全部功能", "发现工具页的全部功能"),
        ("发送到画布或言绘", "发送到画布或创作"),
        ('"回到言绘"', '"回到创作"'),
        ('"打开言绘"', '"打开创作"'),
        ('"言绘"', '"创作"'),
    ),
    "SketchUiWorkspace-BP_RNFEK.js": (
        ("UI 草图精绘 · Atelier SQL 图片历史", "UI 草图精绘 · 本地图片历史"),
    ),
    "sketchHistory-DYudvmgb.js": (("无法打开 Atelier 图片历史数据库", "无法打开本地图片历史数据库"),),
    "ScriptWriterHost-Cr0yYF9X.js": (("言绘", "创作"),),
    "ScriptWriterPanel-CtZTkGuS.js": (("按需发送到言绘或画布", "按需发送到创作或画布"),),
    "layerComposerRuntime-DgwArsA3.js": (("请选择本工具导出的 Atelier 图层合成工程", "请选择本工具导出的图层合成工程"),),
    "spineLabRuntime-BGZuo_Bf.js": (
        ("请选择 100 MB 以内的 Atelier Spine 工程 ZIP", "请选择 100 MB 以内的 Spine 工程 ZIP"),
        ("请选择本工具导出的 Atelier Spine 工程包", "请选择本工具导出的 Spine 工程包"),
        ("Atelier · Spine", "Cat‘s TV · Spine"),
        ("在 Atelier 中导入整个 ZIP", "在工作台中导入整个 ZIP"),
    ),
    "FreeSequenceWorkspace-DJ2q3K5e.js": (('`Atelier-${e==="raw"?"原始动作帧图":"自由序列"}', '`Cat‘s TV-${e==="raw"?"原始动作帧图":"自由序列"}'),),
    "GifMergeWorkspace-Co2P2Lyd.js": (("`Atelier-GIF帧合并.", "`Cat‘s TV-GIF帧合并."),),
    "LayerComposerWorkspace-BQqRGHup.js": (("`Atelier-图层合成.", "`Cat‘s TV-图层合成."),),
    "MapStitchWorkspace-DzqHiWzs.js": (("`Atelier-地图.", "`Cat‘s TV-地图."),),
    "SpriteSheetAdjustWorkspace-ChirhuVY.js": (
        ('"Atelier-动作预览.gif"', '"Cat‘s TV-动作预览.gif"'),
        ('"Atelier-序列图.png"', '"Cat‘s TV-序列图.png"'),
    ),
    "StarterCharacterWorkspace-BR3g52KS.js": (('"Atelier-像素角色.zip"', '"Cat‘s TV-像素角色.zip"'),),
    "TileAdjustWorkspace-BudIc2fK.js": (("`Atelier-瓦片地图.", "`Cat‘s TV-瓦片地图."),),
    "VideoFramesWorkspace-2QfdZIKm.js": (
        ('"Atelier-视频序列图.png"', '"Cat‘s TV-视频序列图.png"'),
        ('`Atelier-${e==="raw"?"采样原帧":', '`Cat‘s TV-${e==="raw"?"采样原帧":'),
    ),
    "terrain.worker-ntXb8Fuo.js": (('"Atelier-地形资源.zip"', '"Cat‘s TV-地形资源.zip"'),),
}


def patch_workbench_brand(output: Path):
    for filename, changes in RENDER_COPY.items():
        file = output / filename
        source = file.read_text()
        for before, after in changes:
            if before not in source:
                raise ValueError(f"Workbench display copy no longer matches the pinned source: {filename}: {before}")
            source = source.replace(before, after)
        file.write_text(source)
