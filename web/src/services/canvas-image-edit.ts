import { offlineEdit } from "./offline-image-edit";
import { runLocalImageTool as local } from "./api/local-creation";
import { ApiError } from "./api/request";
import { type ImageEdit } from "@/lib/canvas/image-edit";
import { getLocalCreation, localCreationReadDelay, type LocalCreationJob } from "@/services/api/local-creation";
import { waitForRetryDelay } from "@/lib/retry-delay";
import { getResourceBlob, resourceStorageKey } from "@/services/api/resources";
import { getImageBlob, resolveImageUrl } from "@/services/image-storage";
import type { CanvasNodeData } from "@/types/canvas";

export type EditOutput = { blob: Blob; label: string; resourceId?: string };
export type RunImageEdit = (node: CanvasNodeData, request: ImageEdit, progress: (text: string) => void) => Promise<CanvasNodeData[]>;

export async function editSource(node: CanvasNodeData, signal: AbortSignal) {
    const key = node.metadata?.storageKey;
    const cached = key && (await getImageBlob(key));
    if (cached) return cached;
    const src = await resolveImageUrl(key, node.metadata?.content, { cacheMiss: true, renderable: true });
    if (!src) throw Error("原图不可用");
    const response = await fetch(src, { credentials: "same-origin", signal });
    if (!response.ok) throw Error("读取原图失败");
    return response.blob();
}

export async function suggestMotion(node: CanvasNodeData, signal: AbortSignal) {
    return (await local(await editSource(node, signal), { action: "suggest" }, signal)).points;
}

async function readResult(id: string, signal: AbortSignal) {
    const blob = await getResourceBlob(resourceStorageKey(id), { signal });
    if (!blob) throw Error("无法读取渠道返回的图片");
    return blob;
}

async function layerAlpha(blob: Blob) {
    const image = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(image, 0, 0, 256, 256);
    image.close();
    const pixels = ctx.getImageData(0, 0, 256, 256).data;
    let clear = 0;
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i] < 30) clear++;
    return clear / (256 * 256);
}

// Keep every foreground even if the provider ignores a smaller requested limit.
async function combineForegrounds(parts: EditOutput[], signal: AbortSignal): Promise<EditOutput> {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d")!;
    for (const [i, part] of parts.entries()) {
        signal.throwIfAborted();
        const image = await createImageBitmap(part.blob);
        try {
            if (!i) {
                canvas.width = image.width;
                canvas.height = image.height;
            }
            ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        } finally {
            image.close();
        }
    }
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((data) => (data ? resolve(data) : reject(Error("合并前景失败"))), "image/png"));
    return { blob, label: "合并前景" };
}

export async function arrangeLayers(outputs: EditOutput[], limit: number, signal: AbortSignal) {
    if (outputs.length < 2) throw Error("模型只返回了单张图片，未返回独立图层。没有再次提交。");
    const layers = await Promise.all(outputs.map(async (item) => ({ ...item, alpha: await layerAlpha(item.blob) })));
    const base = layers.find((item) => item.alpha < 0.001);
    if (!base) throw Error("分层结果缺少背景图。");
    const result: EditOutput[] = [{ ...base, label: "背景" }];
    for (const part of layers) {
        if (part === base || part.alpha >= 0.99999) continue;
        let layer: EditOutput = part;
        if (part.alpha < 0.001) {
            const cut = await local(part.blob, { action: "cutout" }, signal);
            layer = { blob: cut.images[0], label: "" };
        }
        result.push({ ...layer, label: part.label || "前景 " + result.length });
    }
    if (result.length < 2) throw Error("没有可用的前景图层");
    if (result.length > limit) {
        const overflow = result.splice(limit - 1);
        result.push(await combineForegrounds(overflow, signal));
    }
    return result;
}

async function readEditJob(canvasId: string, id: string, signal: AbortSignal, waitForChange = false) {
    for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted();
        try {
            return await getLocalCreation(canvasId, id, signal, waitForChange);
        } catch (error) {
            if (attempt >= 5 || !(error instanceof ApiError && error.retryable)) throw error;
            await waitForRetryDelay(1500 * (attempt + 1), signal);
        }
    }
}

async function observeImageEdit(canvasId: string, node: CanvasNodeData, edit: ImageEdit, job: LocalCreationJob, progress: (text: string) => void, signal: AbortSignal) {
    const id = job.id;
    const provider = job.provider;
    let waitStarted: number | undefined;
    while (job.state === "running" || job.state === "pending") {
        await waitForRetryDelay(localCreationReadDelay(job, waitStarted), signal);
        waitStarted = job.state === "running" ? Date.now() : undefined;
        job = await readEditJob(canvasId, id, signal, waitStarted !== undefined);
    }
    if (job.id !== id || job.provider !== provider || job.settings?.referenceNodeId !== node.id || job.settings.imageEdit !== (edit.action === "layers" ? "layers" : "motion") || job.kind !== "image") throw Error("结果与当前原图不匹配");
    if (job.state !== "completed" || !job.resourceId) throw Error(job.detail || "未取得生成结果");
    if (edit.action === "layers") {
        progress("正在检查透明图层…");
        const outputs = await Promise.all((job.layerIds || []).map(async (resourceId) => ({ blob: await readResult(resourceId, signal), label: "", resourceId })));
        return arrangeLayers(outputs, edit.limit, signal);
    }
    throw Error("这是旧版帧序列任务，请在素材库查看原始结果。");
}

export async function generateEdit(canvasId: string, node: CanvasNodeData, edit: ImageEdit, progress: (text: string) => void, signal: AbortSignal, id?: string, resume = false, maskDataUrl?: string): Promise<EditOutput[]> {
    if (resume && id && !edit.route && (edit.engine === "banana" || edit.engine === "codex")) {
        const job = await readEditJob(canvasId, id, signal);
        if (job.id !== id || job.provider !== (edit.engine === "banana" ? "gemini-web" : "codex")) throw Error("图片任务与当前渠道不匹配");
        return observeImageEdit(canvasId, node, edit, job, progress, signal);
    }
    const source = await editSource(node, signal);
    if (edit.route) {
        const { runVisualEdit } = await import("./tool-generation/visual-edit");
        return runVisualEdit({ source, canvasId, edit, progress, signal, id, resume, maskDataUrl });
    }
    if (["edge", "resize2x"].includes(edit.engine)) return offlineEdit(source, edit, signal);
    progress(edit.engine === "realesrgan" ? "正在本机进行 2× AI 超分…" : "正在使用本机模型处理图片…");
    const { images } = await local(source, edit, signal);
    const label = edit.action === "resize" ? "AI 超分 2×" : "智能抠图";
    return images.map((blob, i) => ({ blob, label: edit.action === "layers" ? (i === 0 ? "背景" : "前景 " + i) : label }));
}
