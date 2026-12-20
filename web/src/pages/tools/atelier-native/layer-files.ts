import { createClientId } from "@/lib/client-id";
import { exportGameToolArchive, exportGameToolFile } from "./game-tool-delivery";

import { sanitizeDownloadFileName } from "@/lib/canvas/canvas-media-download";
import type { ArtworkSource } from "./artwork-layers";
import { canvasPng, createRasterCanvas, encodeLayeredPsd, renderLayerComposition, type RasterLayer } from "./psd-project";

// PNG files keep their positions on transparent, original-size canvases.
export async function pngFiles(source: ArtworkSource, layers: RasterLayer[], signal: AbortSignal) {
    const files: File[] = [];
    for (const [index, layer] of layers.entries()) {
        signal.throwIfAborted();
        if (!layer.image) throw new Error("图层缺少图片，无法导出。");
        const name = String(index + 1).padStart(2, "0") + "-" + sanitizeDownloadFileName(layer.name, "图层") + ".png";
        if (layer.image.type === "image/png" && layer.opacity === 1 && !layer.x && !layer.y &&
            layer.width === source.width && layer.height === source.height) {
            files.push(new File([layer.image], name, { type: "image/png" }));
            continue;
        }
        const bitmap = await createImageBitmap(layer.image);
        try {
            const { canvas, context } = createRasterCanvas(source.width, source.height);
            context.globalAlpha = layer.opacity;
            context.drawImage(bitmap, layer.x, layer.y, layer.width, layer.height);
            files.push(new File([await canvasPng(canvas)], name, { type: "image/png" }));
        } finally { bitmap.close(); }
    }
    signal.throwIfAborted();
    return files;
}

// Keep high-resolution originals for single-layer download. Document formats
// and canvas handoffs need the layer at its edited size, with its origin intact.
async function placedLayers(layers: RasterLayer[], signal: AbortSignal) {
    const placed: RasterLayer[] = [];
    for (const layer of layers) {
        signal.throwIfAborted();
        if (!layer.image) throw Error("图层缺少图像。");
        const bitmap = await createImageBitmap(layer.image);
        try {
            if (bitmap.width === layer.width && bitmap.height === layer.height) {
                placed.push(layer);
            } else {
                const { canvas, context } = createRasterCanvas(layer.width, layer.height);
                context.drawImage(bitmap, 0, 0, layer.width, layer.height);
                placed.push({ ...layer, image: await canvasPng(canvas) });
            }
        } finally { bitmap.close(); }
    }
    return placed;
}

export async function mergePlacedLayers(source: ArtworkSource, layers: RasterLayer[], signal: AbortSignal) {
    const placed = await placedLayers(layers, signal);
    const { canvas } = await renderLayerComposition(source.width, source.height, placed);
    const image = await canvasPng(canvas);
    signal.throwIfAborted();
    return {
        id: createClientId(), name: "合并 · " + layers.at(-1)!.name, image,
        x: 0, y: 0, width: source.width, height: source.height, visible: true, opacity: 1,
    };
}

export type LayerOutput = "psd" | "zip" | "canvas" | "composite" | "single";

export async function exportLayerDocument(source: ArtworkSource, layers: RasterLayer[], selected: RasterLayer | undefined,
    format: LayerOutput, signal: AbortSignal, send: (files: File[]) => Promise<void>) {
    const name = sanitizeDownloadFileName(source.file.name.replace(/\.[^.]+$/, ""), "图层");
    if (format === "single") {
        if (!selected?.image) throw Error("请先选择一个图层。");
        return exportGameToolFile({ name: sanitizeDownloadFileName(selected.name, "图层") + ".png", blob: selected.image }, { signal });
    }
    const visibleOnly = format === "canvas" || format === "composite";
    const list = await placedLayers(visibleOnly ? layers.filter(l => l.visible) : layers, signal);
    if (!list.length) throw Error("没有可导出的图层。");
    if (format === "psd" || format === "composite") {
        const blob = format === "psd" ? await encodeLayeredPsd(source.width, source.height, list) :
            await canvasPng((await renderLayerComposition(source.width, source.height, list)).canvas);
        return exportGameToolFile({ name: name + (format === "psd" ? "-分层.psd" : "-合成.png"), blob }, { signal });
    }
    const files = await pngFiles(source, list, signal);
    if (format === "canvas") return send(files);
    return exportGameToolArchive(name + "-图层.zip", files.map(blob => ({ name: blob.name, blob })), { signal });
}
