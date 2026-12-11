import { readPsd, writePsd, type Color, type Layer, type PixelData, type Psd } from "ag-psd";

export type RasterLayer = {
    id: string;
    name: string;
    x: number;
    y: number;
    width: number;
    height: number;
    opacity: number;
    visible: boolean;
    image?: Blob;
};

export type UiLayer = RasterLayer & {
    parentId?: string;
    kind: "group" | "image" | "text";
    blendMode: string;
    text?: string;
    clipping: boolean;
    artboard?: { x: number; y: number; width: number; height: number };
    effects: string[];
};

export type UiPsdProject = {
    name: string;
    width: number;
    height: number;
    layers: UiLayer[];
    preview?: Blob;
};

export function createRasterCanvas(width: number, height: number) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("当前环境无法处理图层像素。");
    return { canvas, context };
}

export function canvasPng(canvas: HTMLCanvasElement) {
    return new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("无法编码图层 PNG。")), "image/png");
    });
}

function eightBitPixels(data: PixelData): Uint8ClampedArray<ArrayBuffer> {
    if (data.data instanceof Uint16Array) return Uint8ClampedArray.from(data.data, (value) => value / 257);
    if (data.data instanceof Float32Array) return Uint8ClampedArray.from(data.data, (value) => value * 255);
    return new Uint8ClampedArray(data.data);
}

function pixelCanvas(data: PixelData, layer?: Layer) {
    const { canvas, context } = createRasterCanvas(data.width, data.height);
    const pixels = eightBitPixels(data);
    const mask = layer?.realMask?.imageData ? layer.realMask : layer?.mask;
    if (mask?.imageData && !mask.disabled) {
        const maskPixels = eightBitPixels(mask.imageData);
        const fx = (mask.left ?? 0) - (layer?.left ?? 0);
        const fy = (mask.top ?? 0) - (layer?.top ?? 0);
        for (let y = 0; y < data.height; y++) {
            for (let x = 0; x < data.width; x++) {
                const mx = x - fx;
                const my = y - fy;
                const inside = mx >= 0 && my >= 0 && mx < mask.imageData.width && my < mask.imageData.height;
                const alpha = inside ? maskPixels[(my * mask.imageData.width + mx) * 4] : mask.defaultColor ?? 0;
                const index = (y * data.width + x) * 4 + 3;
                pixels[index] = pixels[index] * alpha / 255;
            }
        }
    }
    context.putImageData(new ImageData(pixels, data.width, data.height), 0, 0);
    return canvas;
}

function cssColor(color?: Color, opacity = 1) {
    if (!color || !("r" in color)) return `rgba(0,0,0,${opacity})`;
    return `rgba(${color.r},${color.g},${color.b},${opacity})`;
}

function pixels(value?: { value: number }) {
    return Math.max(0, Math.round(value?.value ?? 0));
}

function addOutline(source: HTMLCanvasElement, dest: CanvasRenderingContext2D, margin: number, width: number, color: string) {
    const { canvas, context } = createRasterCanvas(dest.canvas.width, dest.canvas.height);
    const steps = Math.max(16, Math.min(128, width * 8));
    for (let index = 0; index < steps; index++) {
        const angle = index * 2 * Math.PI / steps;
        context.drawImage(source, margin + Math.cos(angle) * width, margin + Math.sin(angle) * width);
    }
    context.globalCompositeOperation = "source-in";
    context.fillStyle = color;
    context.fillRect(0, 0, canvas.width, canvas.height);
    dest.drawImage(canvas, 0, 0);
}

async function extractSprite(layer: Layer) {
    if (!layer.imageData?.width || !layer.imageData.height) return;
    const source = pixelCanvas(layer.imageData, layer);
    const effects = layer.effects?.disabled ? undefined : layer.effects;
    const strokes = (effects?.stroke ?? []).filter((stroke) => stroke.enabled !== false && stroke.position !== "inside" && stroke.fillType === "color");
    const glow = effects?.outerGlow?.enabled !== false ? effects?.outerGlow : undefined;
    const glowRadius = pixels(glow?.size);
    const margin = Math.max(glowRadius * 2, ...strokes.map((stroke) => pixels(stroke.size)));
    if (!margin) return { image: await canvasPng(source), margin, width: source.width, height: source.height };

    const { canvas, context } = createRasterCanvas(source.width + margin * 2, source.height + margin * 2);
    if (glow && glowRadius) {
        context.save();
        context.shadowColor = cssColor(glow.color, glow.opacity);
        context.shadowBlur = glowRadius;
        // Draw the layer outside the destination; the shadow lies on the visible layer position.
        context.shadowOffsetX = canvas.width;
        context.drawImage(source, margin - canvas.width, margin);
        context.restore();
    }
    for (const stroke of strokes) addOutline(source, context, margin, pixels(stroke.size), cssColor(stroke.color, stroke.opacity));
    context.drawImage(source, margin, margin);
    return { image: await canvasPng(canvas), margin, width: canvas.width, height: canvas.height };
}

export async function inspectUiPsd(file: File, signal?: AbortSignal): Promise<UiPsdProject> {
    signal?.throwIfAborted();
    const psd = readPsd(await file.arrayBuffer(), {
        useImageData: true,
        skipThumbnail: true,
        skipLinkedFilesData: true,
        totalMemoryLimit: 512 * 1024 * 1024,
    });
    const layers: UiLayer[] = [];
    const usedIds = new Set<string>();

    async function readLayers(children: Layer[], parentPath: string, parentId?: string, parentVisible = true, parentOpacity = 1) {
        for (const [index, layer] of children.entries()) {
            signal?.throwIfAborted();
            const path = parentPath + index;
            const requestedId = layer.id === undefined ? undefined : `psd-${layer.id}`;
            const id = requestedId && !usedIds.has(requestedId) ? requestedId : `index-${path}`;
            usedIds.add(id);
            const artboard = layer.artboard?.rect;
            const visible = parentVisible && !layer.hidden;
            const opacity = parentOpacity * (layer.opacity ?? 1);
            const sprite = await extractSprite(layer);
            const margin = sprite?.margin ?? 0;
            const effects = Object.entries(layer.effects ?? {})
                .filter(([, value]) => value && typeof value === "object").map(([effect]) => effect);
            layers.push({
                id, parentId, name: layer.name || (layer.children ? "图层组" : "图层"),
                kind: layer.children ? "group" : layer.text ? "text" : "image",
                x: (artboard?.left ?? layer.left ?? 0) - margin,
                y: (artboard?.top ?? layer.top ?? 0) - margin,
                width: sprite?.width ?? Math.max(0, (artboard?.right ?? layer.right ?? 0) - (artboard?.left ?? layer.left ?? 0)),
                height: sprite?.height ?? Math.max(0, (artboard?.bottom ?? layer.bottom ?? 0) - (artboard?.top ?? layer.top ?? 0)),
                visible, opacity, image: sprite?.image, text: layer.text?.text,
                blendMode: layer.blendMode ?? "normal", clipping: Boolean(layer.clipping), effects,
                artboard: artboard && {
                    x: artboard.left, y: artboard.top,
                    width: artboard.right - artboard.left, height: artboard.bottom - artboard.top,
                },
            });
            if (layer.children) await readLayers(layer.children, `${path}-`, id, visible, opacity);
        }
    }

    await readLayers(psd.children ?? [], "");
    const preview = psd.imageData ? await canvasPng(pixelCanvas(psd.imageData)) : undefined;
    return { name: file.name.replace(/\.(psd|psb)$/i, ""), width: psd.width, height: psd.height, layers, preview };
}

export async function decodeLayerImage(blob: Blob) {
    const bitmap = await createImageBitmap(blob);
    try {
        const { context } = createRasterCanvas(bitmap.width, bitmap.height);
        context.drawImage(bitmap, 0, 0);
        return context.getImageData(0, 0, bitmap.width, bitmap.height);
    } finally {
        bitmap.close();
    }
}

export async function renderLayerComposition(width: number, height: number, layers: readonly RasterLayer[]) {
    const { canvas, context } = createRasterCanvas(width, height);
    for (const layer of layers) {
        if (!layer.image || !layer.visible) continue;
        const bitmap = await createImageBitmap(layer.image);
        try {
            context.globalAlpha = layer.opacity;
            context.drawImage(bitmap, layer.x, layer.y);
        } finally {
            bitmap.close();
        }
    }
    return { canvas, imageData: context.getImageData(0, 0, width, height) };
}

function stablePsdLayerId(id: string) {
    const psdId = /^psd-(\d+)$/.exec(id);
    if (psdId && Number(psdId[1]) <= 0x7fffffff) return Number(psdId[1]);
    let hash = 2166136261;
    for (const character of id) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
    return (hash >>> 1) || 1;
}

export async function encodeLayeredPsd(width: number, height: number, layers: readonly RasterLayer[]) {
    const children: Layer[] = [];
    const ids = new Set<number>();
    for (const layer of layers) {
        if (!layer.image) continue;
        const imageData = await decodeLayerImage(layer.image);
        let id = stablePsdLayerId(layer.id);
        while (ids.has(id)) id = id === 0x7fffffff ? 1 : id + 1;
        ids.add(id);
        children.push({
            id,
            name: layer.name,
            left: layer.x,
            top: layer.y,
            right: layer.x + imageData.width,
            bottom: layer.y + imageData.height,
            opacity: layer.opacity,
            hidden: !layer.visible,
            imageData,
        });
    }
    if (!children.length) throw new Error("请先添加至少一个图层。");
    const composite = await renderLayerComposition(width, height, layers);
    const psd: Psd = { width, height, children, imageData: composite.imageData };
    return new Blob([writePsd(psd)], { type: "image/vnd.adobe.photoshop" });
}
