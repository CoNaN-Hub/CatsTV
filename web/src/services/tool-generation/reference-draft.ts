import type { CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";
import type { AiConfig } from "@/stores/use-config-store";
import { toolGenerationConfig, type AtelierModel } from "./bridge";
import type { ToolChannelModel } from "./tool-channels";
import { imageToolOptions } from "./visual-routing";

export type ReferenceEditModel = AtelierModel | ToolChannelModel;

export function referenceDraft(model: ReferenceEditModel, node: CanvasNodeData, config: AiConfig) {
    const { naturalWidth, naturalHeight } = node.metadata ?? {};
    const options = imageToolOptions(model, naturalWidth || node.width, naturalHeight || node.height);
    if (!model.supportsImageReference || (model.maxImages ?? 1) < 1) throw Error("请选择支持参考图的模型。");
    if ("provider" in model) {
        if (!model.canvasReference) throw Error("此渠道无法在图片节点中编辑原图。");
        const selection: CanvasNodeMetadata["creationModelSelection"] = {
            provider: model.provider,
            settings: {
                model: model.rawModel,
                ratio: options.aspectRatio,
                resolution: options.resolution,
                modelParams: options.effort ? { effort: options.effort } : undefined,
            },
        };
        return { selection };
    }
    return {
        config: toolGenerationConfig(config, {
            mode: "image", toolId: "instruction-edit", prompt: "", model: model.id,
            images: [{}], options,
        }),
        selection: null,
    };
}
