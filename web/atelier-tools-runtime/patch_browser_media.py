"""Wire fixed renderer imports to the existing Cat‘s TV browser media implementations."""
from pathlib import Path


def apply_browser_media(output: Path):
    def patch(name, substitutions, load=None):
        file = output / name
        code = file.read_text()
        for old, new in substitutions:
            if code.count(old) != 1:
                raise ValueError(f"Unsupported Atelier source {name}: expected one {old!r}")
            code = code.replace(old, new)
        if load:
            code = f'import{{{load}}}from"../../browser-media.js";' + code
        file.write_text(code)

    patch("ImageWashWorkspace-6XNRBlx5.js", [
        ('import{localModelCommand as F}from"./localModels-CLyxIA7g.js";', ""),
        ('r("本地模型路径")', 'r("浏览器处理")'),
        ('onClick:()=>void ft()', 'onClick:()=>d("浏览器已就绪，无需选择模型文件夹。")'),
        ('r("选择模型文件夹")', 'r("查看运行方式")'),
    ], "browserWashStatus as F")
    patch("imageWash-CcD-JfUP.js", [
        ("B as runWashImage", "browserWash as runWashImage"),
    ], "browserWash")
    patch("ImageUpscaleWorkspace-36jcoDcr.js", [
        ('import{localModelCommand as U}from"./localModels-CLyxIA7g.js";', ""),
        ('Q?"当前显卡使用 Vulkan 保真放大；创意重绘需要兼容的 ROCm 显卡与驱动。"', 'Q?`当前使用 ${browserUpscaleLabel()}。本机创意模型尚未就绪。`'),
        ('Q=h?.imageUpscaleCreativeSupported===!1,Ee=h?.hardware.backend==="rocm"||h?.hardware.backend==="vulkan",te=Ee&&!k,Qe=Ee?k?"AMD ROCm":"Vulkan GPU":h?.hardware.backend==="cuda"?"NVIDIA CUDA":"本机 GPU",We=[`upscale_models/${i.upscaler==="anime"?"RealESRGAN_x4plus_anime_6B.pth":"RealESRGAN_x4plus.pth"}`,...M&&i.creativity>-10?[i.model==="klein4b"?"diffusion_models/flux-2-klein-4b-Q4_K_M.gguf":"diffusion_models/flux-2-klein-9b-Q4_K_M.gguf",i.model==="klein4b"?"text_encoders/Qwen3-4B-Q4_K_M.gguf":"text_encoders/qwen_3_8b_fp8mixed.safetensors","vae/flux2-vae.safetensors"]:[]],Ye=te?h?.imageUpscaleVulkanReady:!h?.imageUpscaleMissingFiles?.length&&We.every(s=>h?.imageUpscaleModels?.includes(s))',
         'Q=h?.imageUpscaleCreativeSupported===!1,Qe=k&&h?.imageUpscaleCreativeSupported?"Apple MLX":browserUpscaleLabel(),Ye=k?h?.imageUpscaleCreativeSupported:h?.imageUpscaleFaithfulReady'),
        ('{value:"klein4b",label:`Klein 4B · ${t("8GB 推荐")}`},{value:"klein9b",label:`Klein 9B · ${t("更大模型")}`}', '{value:"klein4b",label:"FLUX.2 Klein 4B · MLX"}'),
        ('已关闭分块重绘，仅执行预放大。', '已关闭重绘，使用保真放大。'),
        ('保护原图轮廓、文字与五官，减少错位重影；0 为自由重绘。', '引导模型保留原图轮廓，并随强度增加原图的混合比例。'),
        (',["分形","fractal",-5,5,"越高使用越细的分块，实际分块 "+Math.min(1024,Math.max(320,i.tile-i.fractal*64))+" px。"]', ''),
        ('children:t("分块大小")', 'children:t("重绘分辨率")'),
        ('R("iu-tile","分块大小"', 'R("iu-tile","重绘分辨率"'),
        ('512 · 8GB 推荐', '512 px'),
        ('768 · 更大上下文', '768 px'),
        ('1024 · 更高显存占用', '1024 px'),
        ('小分块更省显存，大分块有利于连贯的纹理。', '设置整张图重绘时的长边。成品仍按所选放大系数输出。'),
        ('label:`Real-ESRGAN · ${t("通用")}`', 'label:`${browserUpscaleLabel()} · ${t("通用")}`'),
        ('label:`Real-ESRGAN · ${t("动漫插画")}`', 'label:`${browserUpscaleLabel()} · ${t("动漫插画")}`'),
        ('onClick:()=>void Ze()', 'onClick:()=>p(`当前使用${browserUpscaleLabel()}本地处理。`)'),
        ('复用已有运行环境', '查看运行方式'),
        ('准备 GPU 放大…', '准备本地放大…'),
        ('GPU 正在处理…', '本机正在处理…'),
        ('Ye?"所选模型已缓存":"首次使用自动准备并下载模型"', 'Ye?k?"本机 FLUX.2 Klein 4B 已就绪":"本机 Real-ESRGAN 已就绪":"当前使用浏览器插值"'),
        ('模型缓存与运行环境', '本地运行环境'),
        ('k?`Klein ${i.model==="klein4b"?"4B":"9B"} + Real-ESRGAN`:"Real-ESRGAN"', 'k?"FLUX.2 Klein 4B + Real-ESRGAN":browserUpscaleLabel()'),
        ('t(te?"Vulkan 运行组件与两款超分模型合计约 44MB，无需 Python 环境。":k?i.model==="klein4b"?"4B 模型约 5.2GB；缺少运行环境时另下载约 2GB。":"9B 模型约 14GB，采用非商业许可。":"超分模型约 18–64MB；缺少运行环境时另下载约 2GB。")',
         't(k?"Apple MLX 在本机重绘，较大成品再由 Real-ESRGAN 放大。":"保真放大使用本机 Real-ESRGAN。")'),
        (',i.model==="klein9b"&&k&&e.jsx("a",{href:"https://huggingface.co/black-forest-labs/FLUX.2-klein-9B",target:"_blank",rel:"noreferrer",children:t("Klein 9B 模型与许可")})', ''),
        ('!te&&e.jsxs("button",{className:"iu-text-button"', 'e.jsxs("button",{className:"iu-text-button"'),
    ], "browserUpscaleStatus as U,browserUpscaleLabel")
    patch("imageUpscale-ByOAlCGy.js", [
        ("B as runUpscale", "runBrowserUpscale as runUpscale"),
        ('"保真放大 · Real-ESRGAN"', '`保真放大 · ${browserUpscaleLabel()}`'),
        ('`创意放大 · Klein ${r.model==="klein4b"?"4B":"9B"}`', '"创意放大 · FLUX.2 Klein 4B"'),
        (' · 分形 ${r.fractal}', ''),
        (' · 分块 ${r.tile}', ' · 重绘分辨率 ${r.tile}px'),
        ('typeof e.seedLocked=="boolean")return e', 'typeof e.seedLocked=="boolean")return{...e,model:"klein4b"}'),
        ('export{w as UPSCALE_CONFIG', 'const runBrowserUpscale=(file,options,status)=>browserUpscale(file,options,status,x);export{w as UPSCALE_CONFIG'),
    ], "browserUpscale,browserUpscaleLabel")
    patch("FileConvertWorkspace-RiF7_Gpn.js", [
        ('import{n as re,r as Se,i as De,o as ie,t as Pe,j as ze}from"./tauri-api-B-EpyxLc.js";', ""),
        ('ie({multiple:!0,directory:!1,title:t("选择要转换的文件")})', 'browserOpenFiles()'),
        ('const e=i.directory?await ie({directory:!0,title:t("选择导出文件夹")}):await Pe({defaultPath:i.name,title:t("另存转换结果")});if(!e||Array.isArray(e))return;const a=i.directory?await ze(e,i.name):e,r=await v({action:"export",source:i.path,destination:a});', 'const r=browserSaveConversion(i);'),
        ('Se(i.path).then(r=>', 'browserReadConversion(i.path).then(r=>'),
        ('disabled:!i,onClick:()=>void De("open_folder_in_explorer",{path:i.path}).catch(e=>x(b(e)))', 'disabled:!0,title:"浏览器下载目录由浏览器管理"'),
        ('组件单独存放，安装后离线使用。', '常用图片与 ZIP 可在浏览器中处理。PDF、文档和音视频按本机组件提供格式。'),
    ], "browserFileConversionAvailable as re,browserOpenFiles,browserReadConversion,browserSaveConversion")
    patch("fileConvert-DCLgUgSu.js", [
        ("B as cancelConvert", "browserCancelConversion as cancelConvert"),
        ("L as convertPreview", "browserConversionPreview as convertPreview"),
        ("F as convertRequest", "browserConvert as convertRequest"),
        ("M as saveConvertedMedia", "browserConvertedMedia as saveConvertedMedia"),
        ("H as stageConvertFiles", "browserStageFiles as stageConvertFiles"),
    ], "browserCancelConversion,browserConversionPreview,browserConvert,browserConvertedMedia,browserStageFiles")
