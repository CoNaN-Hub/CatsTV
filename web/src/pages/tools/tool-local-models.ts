export const localModelNames = {
    realesrgan: "Real-ESRGAN",
    "flux-klein": "FLUX.2 Klein 4B",
    isnet: "ISNet FP16",
    whisper: "Whisper",
};

export type ToolLocalModelId = keyof typeof localModelNames;
export type ToolLocalModelStatus = Partial<Record<ToolLocalModelId, boolean>>;
type ModelUse = { id: ToolLocalModelId; action: string };

const modelUses: Partial<Record<string, readonly ModelUse[]>> = {
    "atelier:image-upscale": [
        { id: "realesrgan", action: "保真放大使用通用或动漫插画权重。" },
        { id: "flux-klein", action: "创意放大使用本机重绘模型。" },
    ],
    "atelier:cutout-repair": [{ id: "isnet", action: "提取目标或生成单层时，如果返回图不带可用的透明通道，用本地模型抠出主体。" }],
    "atelier:layers": [{ id: "isnet", action: "逐层生成的流程会用本地模型抠出各层主体。支持直接生成透明图层的模型可跳过此步骤。" }],
    "atelier:image-extract": [{ id: "isnet", action: "AI 改图或高清放大后，用于恢复原透明图层的透明背景。" }],
    "atelier:svg-editor": [{ id: "isnet", action: "一键透明主体抠图或编辑透明图层时，用于处理带背景的返回图。" }],
    "atelier:parallax-poster": [{ id: "isnet", action: "AI 修改透明图层后，如果返回图带背景，用于恢复透明背景。" }],
    "atelier:image-brush": [{ id: "isnet", action: "用 AI 抠图、提取印章或生成变体时，用于处理带背景的返回图。" }],
    "atelier:collage-studio": [{ id: "isnet", action: "导入不透明图片并自动去背时可在本机运行。用 AI 提取贴纸时，也可为带背景的返回图去背。" }],
    "atelier:sticker-maker": [{ id: "isnet", action: "用 AI 抠图、生成贴纸或重绘风格时，用于处理带背景的返回图。" }],
    "atelier:form-fill": [{ id: "isnet", action: "用 AI 塑形生成时，如果返回图带背景，用本地模型抠出主体。" }],
    "atelier:character-parts": [{ id: "isnet", action: "提取角色部件或补全遮挡时，用于处理带背景的部件图。" }],
    transcription: [{ id: "whisper", action: "在转写模型菜单选择本地 Whisper base 或 small。两项分别使用对应的本地权重。" }],
};

export function toolLocalModels(toolId: string): readonly ModelUse[] {
    return Object.hasOwn(modelUses, toolId) ? modelUses[toolId] ?? [] : [];
}
