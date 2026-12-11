"""Install provider adapters into a copied Atelier runtime. The source ASAR stays untouched."""
import argparse
from pathlib import Path
from shutil import copyfile


GLOBAL = "globalThis.__beeftvAtelierGeneration"
PATCHES = {
    "GenerationRunner-CPwq17lj.js": [
        (
            "n()&&t({generate:l.generate,runExpandImage:l.runExpandImage,runEditImage:l.runEditImage,generateChartBatch:l.generateChartBatch})",
            f"n()&&t({GLOBAL}?.bindRunner(e)??{{generate:l.generate,runExpandImage:l.runExpandImage,runEditImage:l.runEditImage,generateChartBatch:l.generateChartBatch}})",
        ),
    ],
    "toolVisionModels-Mg7pUZbz.js": [
        (
            "async function C(e,n,t,o,i){const r=",
            f"async function C(e,n,t,o,i){{if({GLOBAL})return {GLOBAL}.runVision(e,n,t,o,i);const r=",
        ),
    ],
    "api.manager-DmRLoYT9.js": [
        (
            "function Wq(e,t){return e?",
            f"function Wq(e,t){{if(e?.beeftv&&{GLOBAL})return true;return e?",
        ),
        (
            "function st(e,t){if(lt(e.id)",
            f"function st(e,t){{if(e?.beeftv&&{GLOBAL})return true;if(lt(e.id)",
        ),
    ],
    "studioLayerSplitRun-Dph43jmE.js": [
        (
            'async function uo(o){let r;',
            f'async function uo(o){{if(o.mode==="auto"&&o.imageConfig?.supportsImageLayers&&{GLOBAL})return {GLOBAL}.runImageLayers(o);let r;',
        ),
    ],
    "StudioLayerSplitWorkspace-zdhx97ox.js": [
        (
            'p.mode==="auto"&&!be("Chat",p.chatModelId)',
            'p.mode==="auto"&&!l.supportsImageLayers&&!be("Chat",p.chatModelId)',
        ),
        (
            't.mode==="auto"&&!oe,onClick:g',
            't.mode==="auto"&&!ae?.supportsImageLayers&&!oe,onClick:g',
        ),
        (
            't.mode==="auto"?s.jsxs(s.Fragment,{children:[s.jsx("span",{className:"ls-model-label",children:o("看图")})',
            't.mode==="auto"&&!ae?.supportsImageLayers?s.jsxs(s.Fragment,{children:[s.jsx("span",{className:"ls-model-label",children:o("看图")})',
        ),
    ],
    "StudioMotionControlWorkspace-DkgTAeqE.js": [
        (
            "onDismissTask:C})",
            "onDismissTask:C,motionModels})",
        ),
        (
            "jsx(ys,{getCanvasNodes:h",
            f"jsx(ys,{{motionModels:{GLOBAL}?D.filter(config=>config.supportsMotionControl||config.supportsMotionReference):void 0,getCanvasNodes:h",
        ),
        (
            'Q=Qe(i.model),Se=Q==="fal"?$e:We,L=',
            'Q=Qe(i.model),Se=Q==="fal"?$e:We,motionConfig=motionModels?.find(config=>config.id===i.model)||motionModels?.[0],L=',
        ),
        (
            'o("Kling · 动作迁移")',
            'motionModels?(motionConfig?.supportsMotionControl?"专用动作迁移":"动作参考 · 保持角色外观"):o("Kling · 动作迁移")',
        ),
        (
            'u.model.includes("v3")?"3.0":"v2.6"',
            'motionModels?(motionModels.find(config=>config.id===u.model)||motionConfig)?.modelName:u.model.includes("v3")?"3.0":"v2.6"',
        ),
        (
            'size:15}),"Kling"',
            'size:15}),motionModels?(motionConfig?.supportsMotionControl?"专用动作迁移":"动作参考"):"Kling"',
        ),
        (
            'value:i.model,options:Se.map((s,r)=>({value:s,label:r?"3.0":"v2.6"})),onSelect:s=>L({model:s})',
            'value:motionModels?motionConfig?.id:i.model,options:motionModels?motionModels.map(config=>({value:config.id,label:config.modelName})):Se.map((s,r)=>({value:s,label:r?"3.0":"v2.6"})),onSelect:s=>L({model:s,quality:motionModels?"std":i.quality})',
        ),
        (
            'disabled:E||l||!p.ready||!i.image||!i.videoFile&&!i.videoUrl,title:E?o("正在生成"):o("生成动作迁移视频")',
            'disabled:E||l||!p.ready||!i.image||!i.videoFile&&!i.videoUrl||!!motionModels&&!motionConfig,title:E?o("正在生成"):motionModels&&!motionConfig?"请先配置支持参考视频的模型":o("生成动作迁移视频")',
        ),
        (
            'value:Q,options:[{value:"platform",label:"API"},{value:"fal",label:"Fal"}],onSelect:s=>v(r=>Ge(r,s))',
            'value:motionModels?"beeftv":Q,options:motionModels?[{value:"beeftv",label:"BeefTV"}]:[{value:"platform",label:"API"},{value:"fal",label:"Fal"}],onSelect:s=>motionModels?void 0:v(r=>Ge(r,s))',
        ),
        (
            'options:[{value:"std",label:"STD"},{value:"pro",label:"PRO"},...Q==="platform"?[{value:"4k",label:"4K"}]:[]]',
            'options:motionModels?[{value:"std",label:"模型默认"},...(motionConfig?.resolutions||[]).map(value=>({value,label:value}))]:[{value:"std",label:"STD"},{value:"pro",label:"PRO"},...Q==="platform"?[{value:"4k",label:"4K"}]:[]]',
        ),
        (
            'children:[o("原声"),i.keepSound===',
            'children:[motionModels&&!motionConfig?.supportsMotionControl?"参考音频偏好":o("原声"),i.keepSound===',
        ),
    ],
    "SceneGenerationWorkspace-Drsrl2pV.js": [
        (
            'h=G.find(e=>e.id===l.model)||(l.model?void 0:G[0])',
            f'h=G.find(e=>e.id===l.model)||({GLOBAL}?G.find(e=>e.id.split("::").at(-1)===l.model)||G[0]:l.model?void 0:G[0])',
        ),
    ],
    "StudioRoot-CM1rLxTZ.js": [
        (
            'n.type!=="Image"||n.enabled===!1?!1:n.localComfy?',
            'n.type!=="Image"||n.enabled===!1?!1:n.beeftv?n.supportsImageReference:n.localComfy?',
        ),
        (
            'function WJ(e,t=""){const n=',
            f'function WJ(e,t=""){{if({GLOBAL}){{const preview=[e.thumbnailUrl,t,e.originalUrl,e.content].find(url=>typeof url==="string"&&/^(?:blob:|data:image\/)/.test(url));if(preview)return preview}}const n=',
        ),
    ],
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("frame", type=Path, help="Root of the copied tool frame")
    args = parser.parse_args()
    assets = args.frame / "runtime" / "assets"
    if any(path.is_symlink() for path in (args.frame, assets.parent, assets, *(assets / name for name in PATCHES))):
        parser.error("Apply this overlay to a copied runtime, rather than to a symlinked source.")
    updates = {}
    for name, edits in PATCHES.items():
        path = assets / name
        source = path.read_text(encoding="utf-8")
        for old, new in edits:
            if source.count(new) == 1:
                continue
            if source.count(old) != 1:
                parser.error(f"Unrecognized provider registration in {name}")
            source = source.replace(old, new, 1)
        updates[path] = source
    for path, source in updates.items():
        path.write_text(source, encoding="utf-8")
    copyfile(Path(__file__).with_name("renderer.mjs"), args.frame / "generation.js")


if __name__ == "__main__":
    main()
