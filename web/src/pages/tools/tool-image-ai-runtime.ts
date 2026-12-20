import { createClientId } from "@/lib/client-id";
import { redrawRequest } from "@/lib/canvas/image-edit";
import type { AtelierModel } from "@/services/tool-generation/bridge";
import { routeFor } from "@/services/tool-generation/visual-routing";
import { CANVAS_IMAGE_SLOT_KIND_SOURCE } from "@/lib/canvas/canvas-resource-references";
import { submitBackendGenerationTask } from "@/services/api/generation-task";
import { ownedResourceIdFromMediaRef, resourceStorageKey } from "@/services/api/resources";
import { waitForGenerationTask, type GenerationTask } from "@/services/api/task-center";
import type { AiConfig } from "@/stores/use-config-store";
import type { ReferenceImage } from "@/types/image";
import type { AiToolRunContext, ToolSource } from "./tools-ai-contract";
import { mediaResultsFromTask } from "./tools-ai-results";
import { readToolSource } from "./read-tool-source";

export const TOOL_IMAGE_REFERENCE_LIMIT = 3;
const imageMentions = new RegExp(`@(?:${CANVAS_IMAGE_SLOT_KIND_SOURCE})(\\d+)(?![A-Za-z0-9_])`, "gu");

export function removeToolImageReferenceMention(prompt: string, removedSlot: number) {
    return prompt.replace(imageMentions, (mention, index: string) => {
        const slot = Number(index);
        if (slot === removedSlot) return "";
        return slot > removedSlot ? `@图片${slot - 1}` : mention;
    });
}

export function toolImageReferenceError(prompt: string, imageCount: number) {
    const unresolved = [...prompt.matchAll(imageMentions)].find(([, slot]) => Number(slot) < 1 || Number(slot) > imageCount);
    return unresolved ? `请添加 ${unresolved[0]} 对应的图片，或移除指令里的引用。` : "";
}

export function imageResultsFromTask(task: GenerationTask, signal: AbortSignal) {
    return mediaResultsFromTask(task, "image", signal);
}

function toolImageReference(source: ToolSource, sourceNodeId?: string): ReferenceImage {
    const resourceId = source.resourceId || ownedResourceIdFromMediaRef(undefined, source.url);
    return {
        id: sourceNodeId || resourceId || createClientId(),
        name: source.name,
        type: source.file?.type || "",
        dataUrl: "",
        ...(resourceId ? { storageKey: resourceStorageKey(resourceId) } : { url: source.url }),
        width: source.width,
        height: source.height,
        bytes: source.file?.size,
    };
}

export async function runToolImageEdit({ source, references = [], prompt, config, toolModel, maskDataUrl, originCanvasId, sourceNodeId, taskSource }: {
    source: ToolSource;
    references?: readonly ToolSource[];
    prompt: string;
    config: AiConfig;
    toolModel?: AtelierModel;
    maskDataUrl?: string;
    originCanvasId?: string;
    sourceNodeId?: string;
    taskSource?: string;
}, { signal, trackTask, report }: AiToolRunContext) {
    const instruction = prompt.trim();
    if (source.kind !== "image" || references.some((reference) => reference.kind !== "image")) throw new Error("请选择图片素材");
    if (references.length > TOOL_IMAGE_REFERENCE_LIMIT) throw new Error("最多可添加 3 张参考图");
    if (maskDataUrl && references.length) throw new Error("蒙版重绘使用单张原图");
    if (!instruction) throw new Error("请输入修改要求");
    const referenceError = !maskDataUrl && toolImageReferenceError(instruction, references.length + 1);
    if (referenceError) throw new Error(referenceError);

    if (toolModel && toolModel.id !== config.imageModel) throw Error("所选模型已变更，请重新选择。");
    if (maskDataUrl && toolModel && !toolModel.supportsMask) {
        const { runVisualEdit } = await import("@/services/tool-generation/visual-edit");
        const id = source.resourceId || ownedResourceIdFromMediaRef(source.storageKey, source.url);
        const file = source.file || await readToolSource({ ...source, kind: "image" }, id ? resourceStorageKey(id) : source.storageKey || "", signal);
        const bitmap = await createImageBitmap(file);
        const { width, height } = bitmap;
        bitmap.close();
        const edit = redrawRequest(instruction,true,toolModel.id,routeFor(toolModel,"mask",width,height));
        const [output] = await runVisualEdit({ source:file, canvasId:originCanvasId, edit, progress:report, signal, maskDataUrl });
        return [{ kind: "image" as const, file: new File([output.blob], "改图.png", { type: "image/png" }) }];
    }
    if (config.imageModel?.startsWith("tool-local:")) {
        if (maskDataUrl) throw new Error("请选择支持蒙版编辑的模型");
        const { submitAtelierGeneration, readAtelierGeneration } = await import("@/services/tool-generation/bridge");
        const toolId = taskSource === "tool-product-composite" ? "product-composite" : "instruction-edit";
        const options = { projectId: originCanvasId, signal, toolId };
        const route = toolModel && routeFor(toolModel,"redraw",source.width ?? 0,source.height ?? 0);
        report("正在提交改图任务…");
        const task = await submitAtelierGeneration({
            toolId, mode: "image", prompt: instruction, model: config.imageModel, images: [source, ...references],
            options: {effort:route?.effort, aspectRatio:route?.ratio, resolution:route?.resolution},
        }, options);
        report("正在修改图片…");
        const result = await readAtelierGeneration(task.id, options);
        return result.images.map(({ blob, resourceId }) => {
            if (!blob) throw new Error("无法读取渠道返回的图片");
            const ext = blob.type === "image/jpeg" ? "jpg" : blob.type === "image/webp" ? "webp" : "png";
            return { kind: "image" as const, resourceId, file: new File([blob], `改图.${ext}`, { type: blob.type }) };
        });
    }
    const orderedImages = [toolImageReference(source, sourceNodeId), ...references.map((reference) => toolImageReference(reference))];
    const mask: ReferenceImage | undefined = maskDataUrl ? {
        id: createClientId(), name: "mask.png", type: "image/png", dataUrl: maskDataUrl,
    } : undefined;

    report("正在提交改图任务…");
    const task = await submitBackendGenerationTask({
        projectId: originCanvasId,
        mode: "image",
        prompt: mask ? `只修改蒙版透明区域，其他区域保持不变。${instruction}` : instruction,
        config,
        referenceImages: orderedImages,
        mask,
        signal,
        metadata: { source: taskSource ?? (mask ? "tool-image-mask" : "tool-image-edit"), sourceNodeId },
    });
    trackTask(task.id);
    report("正在修改图片…");
    const completed = await waitForGenerationTask(task.id, { signal, initialTask: task });
    report("正在读取结果…");
    return imageResultsFromTask(completed, signal);
}
