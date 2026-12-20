import { createClientId } from "@/lib/client-id";
import type { AtelierGenerationResult, AtelierModel } from "@/services/tool-generation/bridge";
import { imageToolOptions } from "@/services/tool-generation/visual-routing";
import { alignedPlane, checkedElements, imageAt, nativeLayers, prepare, readArtworkSource, validatePixels, type ArtworkSource, type LayerJournal } from "./artwork-layers";
import { canvasPng, createRasterCanvas, type RasterLayer } from "./psd-project";
import { assertSketchSize } from "./sketch-project";

export type DepthAction = "split" | "edit" | "upscale";
export type DepthRequest = {
    journal?: LayerJournal;
    completedMasks?: Blob[];
    saveMask?: (mask: Blob) => Promise<void>;
    action: DepthAction;
    layer: RasterLayer;
    model: AtelierModel;
    projectId?: string;
    signal: AbortSignal;
    prompt: string;
    elements: string[];
    onProgress: (text: string) => void;
};

export function depthActionCount(action: DepthAction, model: AtelierModel, elements: string[]) {
    return action === "split" && !model.supportsImageLayers ? elements.length : 1;
}

function oneImage(result: AtelierGenerationResult) {
    if (result.images.length !== 1) throw Error("未收到唯一的图层图片，已保留原图层。");
    return imageAt(result, 0);
}

async function pixelsOf(blob: Blob, size?: { width: number; height: number }, expected?: ArtworkSource) {
    const bitmap = await createImageBitmap(blob);
    try {
        assertSketchSize(bitmap.width, bitmap.height);
        if (expected && Math.abs((bitmap.width * expected.height) / (bitmap.height * expected.width) - 1) > 0.06) {
            throw Error("返回的图片与原图比例不符，无法准确对齐。");
        }
        const { width, height } = size ?? bitmap;
        const { canvas, context } = createRasterCanvas(width, height);
        context.drawImage(bitmap, 0, 0, width, height);
        const pixels = context.getImageData(0, 0, width, height);
        canvas.width = 0;
        return pixels;
    } finally {
        bitmap.close();
    }
}

function hasPixels({ data }: ImageData) {
    for (let i = 3; i < data.length; i += 4) {
        if (data[i]) return true;
    }
    return false;
}

async function encode(pixels: ImageData, signal: AbortSignal) {
    signal.throwIfAborted();
    const { canvas, context } = createRasterCanvas(pixels.width, pixels.height);
    context.putImageData(pixels, 0, 0);
    const image = await canvasPng(canvas);
    canvas.width = 0;
    signal.throwIfAborted();
    return image;
}

// Keep the display rectangle independent of the PNG's pixel dimensions.
async function modify(run: DepthRequest, source: ArtworkSource, generate: Awaited<ReturnType<typeof prepare>>, placement: string) {
    const { signal, layer, model } = run;
    const upscale = run.action === "upscale";
    const goal = upscale ? "提高分辨率并精修细节。保持主体、颜色和轮廓不变，输出至少两倍像素宽高。" : "只修改图层中已有的可见内容。";
    const factor = upscale ? 2 : 1;
    const options = imageToolOptions(model, source.width * factor, source.height * factor);
    run.onProgress(upscale ? "正在放大图层…" : "正在修改图层…");
    const blob = oneImage(await generate("image", [goal, run.prompt.trim(), placement].join("\n"), options));
    const output = await pixelsOf(blob, upscale ? undefined : source, source);
    if (upscale && (output.width <= source.width || output.height <= source.height)) {
        throw Error("模型未返回更高分辨率的图像，已保留原图层。请换用支持更大尺寸的模型。");
    }
    signal.throwIfAborted();
    const base = await pixelsOf(source.file, output);
    let visible = false;
    for (let i = 3; i < output.data.length; i += 4) {
        if (output.data[i] && base.data[i]) visible = true;
        if (!output.data[i] && base.data[i]) {
            for (let c = i - 3; c < i; c++) output.data[c] = base.data[c];
        }
        output.data[i] = base.data[i];
    }
    if (!visible) throw Error("模型输出与图层可见区域没有交集，已保留原图层。");
    return [{ ...layer, image: await encode(output, signal) }];
}

// Consume only the visible source pixels. Solve A = F + R(1-opacity·F) so compositing
// a feathered selection over its remainder reproduces the original alpha.
function extractPart(remainder: ImageData, mask: ImageData, opacity: number) {
    const clear = validatePixels(mask.data, "mask");
    const part = new ImageData(remainder.data.slice(), remainder.width, remainder.height);
    let visible = false;
    for (let i = 3; i < part.data.length; i += 4) {
        const coverage = clear ? mask.data[i] : (mask.data[i - 3] * 54 + mask.data[i - 2] * 183 + mask.data[i - 1] * 19) / 256;
        const alpha = remainder.data[i];
        const selected = Math.round((alpha * coverage) / 255);
        part.data[i] = selected;
        remainder.data[i] = selected === 255 ? 0 : ((alpha - selected) * 255) / (255 - opacity * selected);
        if (selected) visible = true;
    }
    if (!visible) throw Error("蒙版没有选中新像素，已停止拆分。");
    return part;
}

export async function processDepthLayer(request: DepthRequest): Promise<RasterLayer[]> {
    const { action, model, layer, onProgress, signal, projectId } = request;
    signal.throwIfAborted();
    if (!layer.image?.size) throw Error("请先选择有图像的图层。");
    if (action === "edit" && !request.prompt.trim()) throw Error("请先填写图层修改要求。");
    const elements = action === "split" ? checkedElements(request.elements) : [];
    if (!depthActionCount(action, model, elements)) throw Error("请先填写要拆出的前景元素。");
    const file = new File([layer.image], "layer.png", { type: layer.image.type || "image/png" });
    const source = await readArtworkSource(file, signal);
    const { width, height } = source;
    if (action === "upscale") assertSketchSize(width + 1, height + 1);
    const run = { source, model, projectId, signal, journal: request.journal, toolId: "image-extract" };
    const placement = `保持 ${width}×${height} 参考图的画幅比例、原始构图和相对位置。保留透明区域，不移位、不裁切、不添加背景或边框。`;
    const generate = await prepare(run);
    if (action !== "split") return modify(request, source, generate, placement);

    const base = await pixelsOf(file, source);
    if (!hasPixels(base)) throw Error("当前图层没有可拆分的像素。");
    const output: RasterLayer[] = [];
    if (model.supportsImageLayers) {
        onProgress("正在拆分所选图层…");
        const detail = elements.length ? "从后到前拆出" + elements.join("、") : "按主要部件拆分";
        const result = await generate("image", `${detail}。独立返回一张标记为背景的剩余部分和多张透明前景 PNG。只在原图层内补全遮挡。${placement}`, { imageLayers: true, count: 1 });
        const planes: RasterLayer[] = [];
        await nativeLayers({ ...run, elements, onProgress, onLayer: (plane) => planes.push(plane) }, result);
        for (const plane of planes) {
            signal.throwIfAborted();
            const pixels = await pixelsOf(plane.image!, source);
            let visible = false;
            for (let i = 3; i < pixels.data.length; i += 4) {
                pixels.data[i] = Math.min(base.data[i], pixels.data[i]);
                if (pixels.data[i]) visible = true;
            }
            if (!visible) throw Error("拆分结果位于原图层之外，已保留原图层。");
            output.push({ ...layer, id: plane.id, name: output.length ? plane.name : layer.name + " · 剩余", image: await encode(pixels, signal) });
        }
    } else {
        const options = imageToolOptions(model, width, height);
        for (const [index, name] of elements.entries()) {
            signal.throwIfAborted();
            onProgress(`正在提取 ${name}（${index + 1}/${elements.length}）…`);
            const prompt = `只输出「${name}」在原图中可见部分的黑白蒙版。目标区域纯白，其他区域纯黑，只在边缘允许灰阶。不要输出彩色图片或棋盘格。保持原图 ${width}×${height} 的构图、尺寸和位置，不裁切。`;
            // Reapply saved masks locally to the unmodified pixels so resuming
            // does not repeatedly quantize the remaining layer or bill again.
            const saved = request.completedMasks?.[index];
            const blob = saved ?? oneImage(await generate("image", prompt, options));
            const { canvas, context } = await alignedPlane(blob, source);
            const mask = context.getImageData(0, 0, width, height);
            canvas.width = 0;
            const image = await encode(extractPart(base, mask, layer.opacity), signal);
            output.push({ ...layer, id: createClientId(), name, image });
            if (!saved && index + 1 < elements.length) {
                await request.saveMask?.(blob);
                if (request.journal?.recover) return [];
            }
        }
        if (hasPixels(base)) {
            output.unshift({ ...layer, id: createClientId(), name: layer.name + " · 剩余", image: await encode(base, signal) });
        }
        if (output.length < 2) throw Error("蒙版选中了整个图层，请缩小前景范围。");
    }
    signal.throwIfAborted();
    return output;
}
