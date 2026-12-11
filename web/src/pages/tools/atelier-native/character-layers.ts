import { canvasPng, createRasterCanvas, encodeLayeredPsd, type RasterLayer } from "./psd-project";
import { exportGameToolArchive, exportGameToolFile, type GameToolFile } from "./game-tool-delivery";
import { assertSketchSize } from "./sketch-project";

export const characterParts = [
    ["back-hair", "后发"], ["wings-tail", "翅膀或尾部"], ["legs", "腿部"],
    ["shoes", "鞋子"], ["lower-clothing", "下装"], ["torso", "身体"],
    ["upper-clothing", "上装"], ["arms", "手臂"], ["hands", "手部"],
    ["face", "头部与脸"], ["ears", "耳朵"], ["eyes", "眼部"],
    ["mouth", "嘴部"], ["front-hair", "前发"], ["headwear", "头饰"],
    ["accessories", "饰品"], ["held-objects", "手持物"],
] as const;

export type CharacterPartKey = typeof characterParts[number][0];
export type CharacterPartLayer = RasterLayer & { source: "mask" | "generation"; taskId?: string };

export type Backdrop = "alpha" | "green" | "magenta";

export function characterPartPrompt(name: string, width: number, height: number, backdrop: Backdrop, detail: string) {
    const background = backdrop === "alpha" ? "使用真正全透明的 Alpha 通道" :
        backdrop === "green" ? "其他所有区域必须填充纯绿色 #00ff00，不加光泽、阴影或纹理" :
            "其他所有区域必须填充纯洋红 #ff00ff，不加光泽、阴影或纹理";
    return [
        `从参考角色图中提取一个独立部件：${name}。`,
        `维持 ${width}×${height} 原画布构图，部件保留原始绝对位置、大小、角度、线条和颜色，避免缩放、居中或裁切。`,
        "按角色现有样式合理补齐被其他部件挡住的轮廓。画面只保留指定部件，去掉人物其他部分。",
        background,
        detail.trim(),
    ].filter(Boolean).join("\n");
}

function alphaBounds(pixels: ImageData) {
    const { data, width, height } = pixels;
    let left = width, right = -1, top = height, bottom = -1;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (!data[(y * width + x) * 4 + 3]) continue;
            left = Math.min(left, x);
            right = Math.max(right, x);
            top = Math.min(top, y);
            bottom = Math.max(bottom, y);
        }
    }
    if (left > right || top > bottom) throw new Error("此部件没有可保留的像素。");
    return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

async function clippedLayer(pixels: ImageData) {
    const bounds = alphaBounds(pixels);
    const { canvas, context } = createRasterCanvas(bounds.width, bounds.height);
    context.putImageData(pixels, -bounds.x, -bounds.y);
    return { ...bounds, image: await canvasPng(canvas) };
}

export async function extractCharacterMask(source: Blob, mask: Blob) {
    const [base, alpha] = await Promise.allSettled([createImageBitmap(source), createImageBitmap(mask)]);
    try {
        if (base.status === "rejected") throw base.reason;
        if (alpha.status === "rejected") throw alpha.reason;
        const { width, height } = base.value;
        assertSketchSize(width, height);
        if (alpha.value.width !== width || alpha.value.height !== height) throw new Error("蒙版必须与原图尺寸一致。");
        const { context } = createRasterCanvas(width, height);
        context.drawImage(base.value, 0, 0);
        const pixels = context.getImageData(0, 0, width, height);
        context.clearRect(0, 0, width, height);
        context.drawImage(alpha.value, 0, 0);
        const maskPixels = context.getImageData(0, 0, width, height).data;
        const usesAlpha = maskPixels.some((value, index) => index % 4 === 3 && value < 255);
        for (let offset = 0; offset < pixels.data.length; offset += 4) {
            const coverage = usesAlpha ? maskPixels[offset + 3] :
                (maskPixels[offset] * 54 + maskPixels[offset + 1] * 183 + maskPixels[offset + 2] * 19) / 256;
            pixels.data[offset + 3] *= coverage / 255;
        }
        return await clippedLayer(pixels);
    } finally {
        if (base.status === "fulfilled") base.value.close();
        if (alpha.status === "fulfilled") alpha.value.close();
    }
}

export async function normalizeGeneratedCharacterLayer(
    blob: Blob, width: number, height: number, backdrop: Backdrop,
) {
    assertSketchSize(width, height);
    const image = await createImageBitmap(blob);
    try {
        const { context } = createRasterCanvas(width, height);
        context.drawImage(image, 0, 0, width, height);
        const pixels = context.getImageData(0, 0, width, height);
        const data = pixels.data;
        let transparent = 0;
        for (let offset = 0; offset < data.length; offset += 4) {
            const red = data[offset], green = data[offset + 1], blue = data[offset + 2];
            const chroma = backdrop === "green" ? green - Math.max(red, blue) : Math.min(red, blue) - green;
            if (backdrop !== "alpha" && chroma > 36) {
                data[offset + 3] *= 1 - Math.min(1, (chroma - 36) / 62);
            }
            if (data[offset + 3] < 250) transparent += 1;
        }
        if (!transparent) {
            throw new Error("模型图片没有可分离的背景。可以换用纯色底，或为该部件导入蒙版。");
        }
        return await clippedLayer(pixels);
    } finally {
        image.close();
    }
}

export async function exportCharacterLayers(
    name: string, width: number, height: number, layers: readonly CharacterPartLayer[],
    format: "psd" | "zip", signal?: AbortSignal,
) {
    if (!layers.length) throw new Error("请先提取角色部件。");
    if (format === "psd") {
        const blob = await encodeLayeredPsd(width, height, layers);
        return exportGameToolFile({ name: `${name}-角色分层.psd`, blob }, { signal });
    }
    const files: GameToolFile[] = [];
    const records = layers.map(({ image, ...layer }) => {
        const file = `parts/${layer.id}.png`;
        if (image) files.push({ name: file, blob: image });
        return { ...layer, file };
    });
    const manifest = { version: 1, width, height, layers: records };
    files.push({ name: "parts.json", blob: new Blob([JSON.stringify(manifest, null, 2)], { type: "application/json" }) });
    return exportGameToolArchive(`${name}-角色分层.zip`, files, { signal });
}
