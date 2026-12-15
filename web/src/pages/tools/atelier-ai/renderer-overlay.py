"""Install provider adapters into a copied Atelier runtime. The source ASAR stays untouched."""
import argparse
from pathlib import Path
from shutil import copyfile


GLOBAL = "globalThis.__catstvAtelierGeneration"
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
            f"function Wq(e,t){{if(e?.catstv&&{GLOBAL})return true;return e?",
        ),
        (
            "function st(e,t){if(lt(e.id)",
            f"function st(e,t){{if(e?.catstv&&{GLOBAL})return true;if(lt(e.id)",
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
            'value:motionModels?"beeftv":Q,options:motionModels?[{value:"beeftv",label:"Cat’s TV"}]:[{value:"platform",label:"API"},{value:"fal",label:"Fal"}],onSelect:s=>motionModels?void 0:v(r=>Ge(r,s))',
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
            'n.type!=="Image"||n.enabled===!1?!1:n.catstv?n.supportsImageReference:n.localComfy?',
        ),
        (
            'function WJ(e,t=""){const n=',
            f'function WJ(e,t=""){{if({GLOBAL}){{const preview=[e.thumbnailUrl,t,e.originalUrl,e.content].find(url=>typeof url==="string"&&/^(?:blob:|data:image\/)/.test(url));if(preview)return preview}}const n=',
        ),
    ],
}


# Disable the old platform pricing fetch and its key/group selector. Only
# Cat’s TV's task centre can determine the cost of a workspace model.
PATCHES["api.manager-DmRLoYT9.js"].append((
    'function Iw(e,t){const i=String(e||"").trim();',
    f'function Iw(e,t){{if({GLOBAL})return Promise.resolve(null);const i=String(e||"").trim();',
))
PATCHES["StudioRoot-CM1rLxTZ.js"].append((
    'preserveSelectionOnModelChange:E=!1,menuClassName:C="",disabled:$=!1})=>{Se();',
    f'preserveSelectionOnModelChange:E=!1,menuClassName:C="",disabled:$=!1}})=>{{if({GLOBAL})return null;Se();',
))

# Provider menus have their own list of platform presets, independent of apiManager.
# Retain the workspace's capability filtering and the host's display names.
PATCHES["StudioRoot-CM1rLxTZ.js"].append((
    'buttonDetail:j,menuFooter:N,effort:U}){Se();const R=tu(t)',
    f'buttonDetail:j,menuFooter:N,effort:U}}){{if({GLOBAL}){{E=false;n={GLOBAL}.pickerModels(n)}}Se();const R=tu(t)',
))
PATCHES["toolVisionModels-Mg7pUZbz.js"].extend([
    ('function M(e,n=[],t={}){const o=', f'function M(e,n=[],t={{}}){{if({GLOBAL})return {GLOBAL}.pickerModels(e).filter(r=>!t.requireImages||r.chatCapabilities?.images!==false);const o='),
    ('function y(e,n){if(!e)return;', f'function y(e,n){{if({GLOBAL})return {GLOBAL}.pickerModels(n).find(i=>i.id===e);if(!e)return;'),
])
PATCHES["CutoutRepairWorkspace-DJ69WElK.js"] = [
    ("LLM 识别目标 · GPT 抠图补图 · 分层 PSD", "识别目标 · 抠图补图 · 分层 PSD"),
    ('v=U.find(r=>r.id===s?.imageModelId),z=ae.find(r=>r.id===s?.chatModelId),w=_e(v?.id||"",s||void 0)',
     f'[selection,changeModel,canSetSize]={GLOBAL}.useEditModels(u,s,C,U,ae,B),v=U.find(r=>r.id===selection.imageModelId),z=ae.find(r=>r.id===selection.chatModelId),w=_e(v?.id||"",selection)'),
    ('g=r=>{B.current||C(a=>a&&{...a,...r})},S=r=>', 'g=changeModel,S=r=>'),
    ('value:s?.chatModelId||"",models:ae', 'value:selection.chatModelId,models:ae'),
    ('value:s?.imageModelId||"",models:U', 'value:selection.imageModelId,models:U'),
    ('onSelect:r=>g({chatModelId:r}),disabled:m||!s', 'onSelect:r=>g({chatModelId:r}),disabled:m||!ae.length'),
    ('onSelect:we,disabled:m||!s', 'onSelect:we,disabled:m||!U.length'),
    ('platformGroup:s.chatGroup,modelId:z.id', 'platformGroup:selection.chatGroup,modelId:z.id'),
    ('platformGroup:s.imageGroup,modelId:v.id', 'platformGroup:selection.imageGroup,modelId:v.id'),
    ('s?.imageModelId||T.imageModelId', 'selection.imageModelId||T.imageModelId'),
    ('s?.chatModelId||T.chatModelId', 'selection.chatModelId||T.chatModelId'),
    ('w.resolutions.length>0&&e.jsx(Ae,{scopeId:"cutout-repair"', 'canSetSize&&w.resolutions.length>0&&e.jsx(Ae,{scopeId:"cutout-repair"'),
    ('imageGroup:s?.imageGroup||T.imageGroup,chatGroup:s?.chatGroup||T.chatGroup,imageResolution:s?.imageResolution,imageQuality:s?.imageQuality',
     'imageGroup:selection.imageGroup||T.imageGroup,chatGroup:selection.chatGroup||T.chatGroup,imageResolution:selection.imageResolution,imageQuality:selection.imageQuality'),
]
PATCHES["LocalEditWorkspace-CrHKya9b.js"] = [
    ('I=ue.find(s=>s.id===t?.imageModelId),D=me.find(s=>s.id===t?.chatModelId),Ae=I?.resolutions?.length?I.resolutions:$e(t?.imageModelId||"")',
     f'[selection,changeModel,canSetSize]={GLOBAL}.useEditModels(l,t,b,ue,me,w),I=ue.find(s=>s.id===selection.imageModelId),D=me.find(s=>s.id===selection.chatModelId),Ae=I?.resolutions?.length?I.resolutions:$e(selection.imageModelId)'),
    ('X=s=>{w.current||b(r=>r&&{...r,...s})},he=s=>', 'X=changeModel,he=s=>'),
    ('const p=J.current,x={version:1,id:f,name:Y,source:L', 'const p=J.current||selection,x={version:1,id:f,name:Y,source:L'),
    ('value:t?.chatModelId||"",models:me', 'value:selection.chatModelId,models:me'),
    ('value:t?.imageModelId||"",models:ue', 'value:selection.imageModelId,models:ue'),
    ('onSelect:s=>X({chatModelId:s}),disabled:!!i||!t', 'onSelect:s=>X({chatModelId:s}),disabled:!!i||!me.length'),
    ('const r=$e(s);X({imageModelId:s,resolution:r.includes(t?.resolution||"")?t.resolution:r[0]||"2K"})},disabled:!!i||!t',
     'const available=ue.find(model=>model.id===s)?.resolutions,r=available?.length?available:$e(s);X({imageModelId:s,resolution:r.includes(selection.resolution)?selection.resolution:r[0]||"2K"})},disabled:!!i||!ue.length'),
    ('platformGroup:t.chatGroup,modelId:D.id', 'platformGroup:selection.chatGroup,modelId:D.id'),
    ('platformGroup:t.imageGroup,modelId:I.id', 'platformGroup:selection.imageGroup,modelId:I.id'),
    ('uiResolution:t.resolution', 'uiResolution:selection.resolution'),
    ('e.jsx(ve,{scopeId:"local-edit",dropdownType:"resolution",', 'canSetSize&&e.jsx(ve,{scopeId:"local-edit",dropdownType:"resolution",'),
    ('dropdownType:"resolution",value:t?.resolution||"2K"', 'dropdownType:"resolution",value:selection.resolution||"2K"'),
    ('onSelect:s=>X({resolution:s}),disabled:!!i||!t', 'onSelect:s=>X({resolution:s}),disabled:!!i||!I'),
]

# Three workspaces use the same extraction API but build independent selectors.
# Each receives a qualified model id, never a provider alias or an API key choice.
PATCHES["layerSplitApi-vhwLEPwY.js"] = [
    ('function x(e){const t=String(e||"").trim().toLowerCase();', f'function x(e){{if({GLOBAL})return e;const t=String(e||"").trim().toLowerCase();'),
    ('function ce(e,t,r=""){const a=', f'function ce(e,t,r=""){{if({GLOBAL})return [];const a='),
    ('function Ze(){try{const e=JSON.parse(localStorage.getItem(le)', f'function Ze(){{if({GLOBAL})return {{}};try{{const e=JSON.parse(localStorage.getItem(le)'),
    ('function tt(e="api",t=k){const r=', f'function tt(e="api",t=k){{if({GLOBAL})return {{channel:e,modelId:e,baseUrl:"",apiKey:""}};const r='),
]
PATCHES["imageExtractService-C-af8iNU.js"] = [
    ('let n=[];if(a.channel==="nb3")',
     f'let n=[];if({GLOBAL})n=await {GLOBAL}.splitArtwork({{...a,imageUrl:r.dataUrl,layerCount:a.nb3LayerCount,prompt:i,width:r.width,height:r.height}});else if(a.channel==="nb3")'),
]


def split_picker(state, options, configs, value, button):
    """Share selection and empty-state handling without changing the editor state."""
    return [
        (state, state.replace(f"[{value},", "[layerChoice,") + f',layerMenu={GLOBAL}.layerPicker({configs},layerChoice),{value}=layerMenu.value'),
        (options, 'layerMenu.options'),
        (button, button.replace('disabled:', f'disabled:!{value}||')),
    ]


PATCHES["ImageExtractWorkspace-TYQj064K.js"] = split_picker(
    '[p,ia]=l.useState(()=>{const e=ne(Ve,"nb3");return Oe(e||"nb3")})',
    'l.useMemo(()=>ve.map(e=>({value:e.id,label:`${e.label}（${e.badge}）`})),[])',
    'S', 'p', 'className:"ie-start-submit",disabled:!f||x.active',
) + [
    ('（支持 Flow 渠道与全部画布模型）', '（使用 Cat’s TV 绘图模型）'),
    ('"先上传或选择图片预览，自由切换 ",a.jsx("strong",{children:"Fal（Nano Banana 3 / Seedream 5.5）"})," 或 ",a.jsx("strong",{children:"Soon（Seedream 5.5）"})," 等拆层渠道与参数，确认后再点击开始拆解。"',
     '"上传图片后，选择支持拆层的 Cat’s TV 模型，确认参数后开始拆解。"'),
    ('a.jsx("strong",{children:_e?.label}),"：",_e?.hint,"。拆解完成后，单层指令改图与 AI 放大支持使用 ",a.jsx("strong",{children:"Flow 渠道"})," 及全部画布模型。"',
     'p?"拆解完成后可用绘图模型修改或放大单个图层。":"请先在 Cat’s TV 中配置支持图层拆分的模型。"'),
]
PATCHES["SvgEditorWorkspace-CFnQzO6a.js"] = split_picker(
    '[x,k]=c.useState(()=>gt(Ce(bt,"nb3")))',
    'c.useMemo(()=>ua.map(e=>({value:e.id,label:`${e.label}（${e.badge}）`})),[])',
    'o', 'x', 'disabled:!_||I.active,onClick:()=>void Ms()',
) + [
    ('（支持 Flow 渠道）', '（使用 Cat’s TV 绘图模型）'),
    ('结合 Flow / Fal / Soon 模型', '使用已配置的 Cat’s TV 模型'),
    # Text-to-SVG has a private HTTP client. Keep its structured prompt and parser.
    ('async function Qa(a){const o=ye.getResolvedModelBaseUrl(a.chatConfig.id),g=ga(a.chatConfig.key,ye.getGlobalApiKey(),a.chatConfig.savedApiKeyId,{platformGroup:a.platformGroup,modelId:a.chatConfig.id,modelName:a.chatConfig.modelName,baseUrl:o,modelSavedApiKeyId:a.chatConfig.savedApiKeyId});if(!g)throw new Error("请先在 API 设置中为所选对话模型填写 Key");if(!o)throw new Error("未配置对话模型接口地址");const m=_s(o),i=',
     'async function Qa(a){const i='),
    ('h=await pa(m,{method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${g}`},body:JSON.stringify({model:a.chatConfig.modelName||a.chatConfig.id,temperature:.4,max_tokens:4096,messages:[{role:"system",content:i},{role:"user",content:a.prompt.trim()}]})});if(!h.ok){const j=await h.text().catch(()=>"");throw new Error(`文生 SVG 请求失败（HTTP ${h.status}）${j?`: ${j.slice(0,140)}`:""}`)}const p=(await h.json()).choices?.[0]?.message?.content,',
     f'p=await {GLOBAL}.runVision(a.chatConfig,i+"\\n"+a.prompt.trim(),[],a.signal),'),
]
PATCHES["ParallaxPosterWorkspace-RsbA_fbo.js"] = split_picker(
    '[d,f]=l.useState(()=>Ve(et(Qe,"nb3")))',
    'l.useMemo(()=>Fa.map(t=>({value:t.id,label:`${t.label}（${t.badge}）`})),[])',
    'n', 'd', 'disabled:!G||X.active,onClick:()=>void Ht()',
) + [
    ('（支持 Flow 渠道）', '（使用 Cat’s TV 绘图模型）'),
    ('请上传风格参考图或切换到 Flow 渠道模型', '请上传风格参考图或切换绘图模型'),
    ('请切换到 Flow 渠道模型或上传一张风格参考图', '请上传一张风格参考图'),
]


PATCHES["CharacterPartsWorkspace-8zpObarQ.js"] = [
    ('const tn=[{id:"nb3",label:"Nano Banana 3 按原图拆 · Fal",hint:"首次按原图整图拆一次，不加约束；拆完在 3D 分层视角里选中图层，用对话描述怎么继续拆"},{id:"flow",label:"Nano Banana 3 按原图拆 · Flow",hint:"同上，使用内置浏览器已登录的 Flow 项目拆层，无需 API Key"},{id:"analyze"',
     'const analyzeModes=[{id:"analyze"'),
    ('splitMode:"nb3",splitRounds:tr', 'splitMode:"analyze",splitRounds:tr'),
    ('An();const Ct=G.useMemo(',
     f'An();const layerMenu={GLOBAL}.layerPicker(e,a.splitMode),tn=[...analyzeModes,...layerMenu.options.filter(item=>item.value).map(item=>({{id:item.value,label:item.label,hint:"使用所选模型按原图拆层，支持继续细分单个图层。"}}))];'
     'G.useEffect(()=>{if(a.splitMode!=="analyze"&&!tn.some(item=>item.id===a.splitMode))pt({splitMode:"analyze"})},[e,a.splitMode]);const Ct=G.useMemo('),
    ('channel:m.splitMode==="flow"?"flow":"nb3",signal:r', 'channel:m.splitMode,signal:r'),
    ('et=l.current.splitMode==="nb3"?"nb3":"flow"', 'et=layerMenu.value'),
    ('t.onStatus(t.channel==="flow"?"Flow 正在按原图拆层（约 40 秒）…":"Nano Banana 3 正在按原图拆层…");const d=await an(t.channel)(h,"",6,s);',
     f't.onStatus("正在按原图拆层…");const d=await {GLOBAL}.splitArtwork({{channel:t.channel,imageUrl:h,layerCount:6,signal:s}});'),
    ('i=an(t.channel,{keyChoice:t.keyChoice,browserScope:t.browserScope});t.onStatus?.(`正在把「${e.name}」送入 ${t.channel==="flow"?"Flow":"Fal"} 二次拆分为 ${d.count} 块…`);const a=await i(await qn(c.canvas),n.prompt,n.numLayers,s);',
     f'i={GLOBAL};t.onStatus?.("正在二次拆分图层…");const a=await i.splitArtwork({{channel:t.channel,imageUrl:await qn(c.canvas),prompt:n.prompt,layerCount:n.numLayers,signal:s}});'),
    ('Ue=()=>void yt("Nano Banana 3 正在按原图拆层…"', 'Ue=()=>void yt("正在按原图拆层…"'),
    ('a.splitMode==="nb3"?"NB3 · Fal":"NB3 · Flow"', 'layerMenu.label||"暂无可用的拆层模型"'),
    ('disabled:!!M,onClick:()=>_e(!0),"aria-label":y("发送二次拆图")', 'disabled:!!M||!layerMenu.value,onClick:()=>_e(!0),"aria-label":y("发送二次拆图")'),
    ('把当前层送入 Flow / NB3 二次拆图', '对当前层二次拆图'),
    ('仅编辑当前选中的这一层，支持 Flow 渠道与全部生图模型', '使用所选绘图模型编辑当前图层'),
    ('for(let g=1;g<d.length;g++){s.throwIfAborted();let l=d[g]', 'for(let g=0;g<d.length;g++){s.throwIfAborted();let l=d[g]'),
    ('await Zn(a.slice(1),c.region,c.mask)', 'await Zn(a,c.region,c.mask)'),
    ('点击「NB3 按原图拆层」，按原图整图拆一次', '点击「按原图拆层」拆分整张图片'),
    ('Nano Banana 3 按原图整图拆一次，不加约束；之后选中图层用对话继续拆', '先拆分整张图片，再选择需要细分的图层'),
    ('y("NB3 按原图拆层")', 'y("按原图拆层")'),
    ('dt?.modelName||y("生图/Flow")', 'dt?.modelName||y("请选择绘图模型")'),
    ('function de(r,m){if(!w||!dt)throw new Error("请选择支持参考图的补图模型（如 Nano Banana / GPT-Image）。")',
     'function de(r,m){if(!w||!dt)throw new Error("请选择支持参考图的补图模型。")'),
    ('if(!dt)throw new Error("请选择支持参考图的补图模型（如 Nano Banana / GPT-Image）。");const m={...Z}',
     'if(!dt)throw new Error("请选择支持参考图的补图模型。");const m={...Z}'),
]
for workspace, suffix in [
    ("StickerMakerWorkspace-ByU9UMzD.js", ""),
    ("ImageBrushWorkspace-90qLQrht.js", ""),
    ("CollageStudioWorkspace-2rXHNvpc.js", "与全生图模型"),
    ("FormFillWorkspace-1tcbJbKB.js", "与全生图模型"),
]:
    PATCHES[workspace] = [(f"（支持 Flow 渠道{suffix}）", "（使用 Cat’s TV 绘图模型）")]


# Empty states and validation errors should point to the actual settings page.
for workspace, edits in {
    "StudioRoot-CM1rLxTZ.js": [
        ('u("请先启用生成模型"):u("请添加 Chat 模型")', 'u("暂无可用的绘图模型"):u("暂无可用的文本模型")'),
    ],
    "CutoutRepairWorkspace-DJ69WElK.js": [("请在 API 设置中启用绘图模型。", "请在 Cat’s TV 的模型设置中启用绘图模型。")],
    "EightDirectionsWorkspace-HGIKFKWP.js": [
        ('m(e||"请先在 API 接入中配置图像模型。"', 'm(e||"请先在 Cat’s TV 中配置绘图模型。"'),
        ('children:r("请先在 API 接入中配置图像模型。"', 'children:r("请先在 Cat’s TV 中配置绘图模型。"'),
    ],
    "SceneGenerationWorkspace-Drsrl2pV.js": [
        ("请先在 API 接入中启用图像模型，再选择模型。", "请先在 Cat’s TV 中启用绘图模型。"),
        ("请先在 API 接入中配置并启用图像模型。", "请先在 Cat’s TV 中配置绘图模型。"),
    ],
    "TerrainEditorWorkspace-BxJSeVOh.js": [("在 API 接入中配置图像模型后，可按地形布局生成概念图。", "在 Cat’s TV 中配置绘图模型后，可按地形布局生成概念图。")],
    "AssetFlowWorkspace-DJ5ifTbi.js": [
        ('!C.length?"请先在 API 接入中配置图像模型。"', '!C.length?"请先在 Cat’s TV 中配置绘图模型。"'),
        ('children:i("请先在 API 接入中配置图像模型。"', 'children:i("请先在 Cat’s TV 中配置绘图模型。"'),
    ],
    "assetFlowRuntime-D24Jfs65.js": [("请先在 API 接入中配置图像模型。", "请先在 Cat’s TV 中配置绘图模型。")],
    "PixelCharacterWorkspace-CECTCjsr.js": [("使用当前模型与 Key；一键处理在本地完成，不消耗生图额度。", "生成角色使用所选绘图模型。一键处理在本地完成，不消耗生图额度。")],
    "StickerMakerWorkspace-ByU9UMzD.js": [
        ("当前非 Flow 模型未配置文生图通道，请切换到 Flow 渠道模型", "请在 Cat’s TV 中配置支持文生图的模型"),
        ("当前环境未提供纯文生图执行器，请切换到 Flow 渠道模型", "当前环境暂不支持纯文生图，请上传参考图"),
    ],
    "ImageBrushWorkspace-90qLQrht.js": [("当前环境未提供文生图执行器，请切换到 Flow 渠道模型", "当前环境暂不支持文生图，请上传参考图")],
}.items():
    PATCHES.setdefault(workspace, []).extend(edits)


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
