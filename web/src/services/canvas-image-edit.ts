import { offlineEdit } from "./offline-image-edit";
import { atelierEndpoint } from "./atelier-local";
import { ApiError } from "./api/request";
import { editPrompt, type EditPoint, type ImageEdit } from "@/lib/canvas/image-edit";
import { getLocalCreation, submitLocalCreation, type LocalCreationJob } from "@/services/api/local-creation";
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

// Only binary media crosses the isolated Atelier boundary. Never forward workspace headers.
async function local(image: Blob, options: ImageEdit | { action: "suggest" | "sheet" | "cutout" }, signal: AbortSignal) {
    const url = atelierEndpoint("image-edit");
    const body = new FormData();
    body.set("image", image, "source");
    body.set("options", JSON.stringify(options));
    const request = () => fetch(url, { method: "POST", credentials: "omit", body, signal, redirect: "error" });
    let response = await request();
    // A pending local suggestion or redraw must not discard a completed cloud result.
    for (let i = 0; response.status === 429 && options.action !== "suggest" && i < 150; i++) {
        await response.body?.cancel();
        await new Promise((resolve) => setTimeout(resolve, 2000));
        signal.throwIfAborted();
        response = await request();
    }
    if (!response.ok) throw Error(response.headers.get("content-type")?.startsWith("text/plain") ? await response.text() : "本机 Atelier 图片服务未启动");
    if (!response.headers.get("content-type")?.startsWith("multipart/")) throw Error("请先安装本机图片工具");
    const result = await response.formData();
    const images = result.getAll("images").filter((item): item is File => item instanceof Blob && item.size > 0);
    const points: EditPoint[] = JSON.parse(String(result.get("points") || "[]"));
    if (!images.length && options.action !== "suggest") throw Error("本地模型没有输出图片");
    return { images, points };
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

async function readEditJob(canvasId: string, id: string, signal: AbortSignal) {
    for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted();
        try {
            return await getLocalCreation(canvasId, id, signal);
        } catch (error) {
            if (attempt >= 5 || !(error instanceof ApiError && error.retryable)) throw error;
            await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
        }
    }
}

async function observeImageEdit(canvasId: string, node: CanvasNodeData, edit: ImageEdit, job: LocalCreationJob, progress: (text: string) => void, signal: AbortSignal) {
    const id = job.id;
    const provider = job.provider;
    while (job.state === "running" || job.state === "pending") {
        await new Promise((resolve) => setTimeout(resolve, 1800));
        signal.throwIfAborted();
        job = await readEditJob(canvasId, id, signal);
    }
    if (job.id !== id || job.provider !== provider || job.settings?.referenceNodeId !== node.id || job.settings.imageEdit !== (edit.action === "layers" ? "layers" : "motion") || job.kind !== "image") throw Error("结果与当前原图不匹配");
    if (job.state !== "completed" || !job.resourceId) throw Error(job.detail || "未取得生成结果");
    if (edit.action === "layers") {
        progress("正在检查透明图层…");
        const outputs = await Promise.all((job.layerIds || []).map(async (resourceId) => ({ blob: await readResult(resourceId, signal), label: "", resourceId })));
        return arrangeLayers(outputs, edit.limit, signal);
    }
    progress("正在合成循环 GIF…");
    const sheet = await readResult(job.resourceId, signal);
    const { images } = await local(sheet, { action: "sheet" }, signal);
    return [{ blob: images[0], label: "动点做图 GIF" }];
}

export async function generateEdit(canvasId: string, node: CanvasNodeData, edit: ImageEdit, progress: (text: string) => void, signal: AbortSignal, id?: string, resume = false): Promise<EditOutput[]> {
    if (edit.engine === "banana" || edit.engine === "codex") {
        const provider = edit.engine === "banana" ? "gemini-web" : "codex";
        if (!id) throw Error("缺少图片任务编号");
        const send = () =>
            submitLocalCreation(canvasId, provider, id, {
                kind: "image",
                model: provider === "gemini-web" ? "Nano Banana 3" : "image_gen",
                referenceNodeId: node.id,
                imageEdit: edit.action === "layers" ? "layers" : "motion",
                prompt: editPrompt(edit),
            });
        let job: LocalCreationJob;
        if (resume) job = await readEditJob(canvasId, id, signal);
        else {
            try {
                job = await send();
            } catch (error) {
                if (!(error instanceof ApiError && error.retryable)) throw error;
                // A lost acknowledgement is not permission to start another generation.
                job = await readEditJob(canvasId, id, signal);
            }
        }
        if (job.id !== id || job.provider !== provider) throw Error("图片任务与当前渠道不匹配");
        progress(edit.action === "layers" ? "正在分解图层，完成后会自动连回原图…" : "正在生成动画帧…");
        return observeImageEdit(canvasId, node, edit, job, progress, signal);
    }
    const source = await editSource(node, signal);
    if (["edge", "mirror", "resize2x"].includes(edit.engine)) return offlineEdit(source, edit, signal);
    const { images } = await local(source, edit, signal);
    const labels = { resize: "本地放大", cutout: "智能抠图", expand: "AI 扩图", animate: "动点做图 GIF", edit: "动点做图", layers: "自动分层" };
    return images.map((blob, i) => ({ blob, label: edit.action === "layers" ? (i === 0 ? "背景" : "前景 " + i) : labels[edit.action] }));
}
