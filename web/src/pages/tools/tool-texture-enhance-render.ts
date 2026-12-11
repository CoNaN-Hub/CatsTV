import { DEFAULT_COLOR_GRADE, type CanvasColorGrade } from "@/lib/canvas/canvas-color-grade";

type Tone = Pick<CanvasColorGrade, "brightness" | "contrast" | "saturate">;
export type TextureStyle = "natural" | "balanced" | "cinematic";
export type TextureAdjustments = Tone & { detail: number };

const styles: Record<TextureStyle, TextureAdjustments> = {
    natural: { brightness: 5, contrast: -8, saturate: -8, detail: 17 },
    balanced: { brightness: 2, contrast: 10, saturate: 5, detail: 36 },
    cinematic: { brightness: -4, contrast: 20, saturate: 9, detail: 42 },
};

export const textureAdjustments: TextureAdjustments = {
    brightness: 0, contrast: 0, saturate: 0, detail: 0,
};

const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const clampGrade = (value: number) => Math.max(0, Math.min(200, value));
const clampChannel = (value: number) => Math.max(0, Math.min(255, value));

export function resolveTextureSettings(style: TextureStyle, intensity: number, adjustments: TextureAdjustments): TextureAdjustments {
    const mix = Math.max(0, Math.min(100, intensity)) / 100;
    const preset = styles[style];
    return {
        brightness: clampGrade(DEFAULT_COLOR_GRADE.brightness + preset.brightness * mix + adjustments.brightness),
        contrast: clampGrade(DEFAULT_COLOR_GRADE.contrast + preset.contrast * mix + adjustments.contrast),
        saturate: clampGrade(DEFAULT_COLOR_GRADE.saturate + preset.saturate * mix + adjustments.saturate),
        detail: Math.max(0, Math.min(100, preset.detail * mix + adjustments.detail)),
    };
}

export function validateTextureDimensions(width: number, height: number) {
    if (width < 1 || height < 1 || width > 10000 || height > 10000 || width * height > 32000000) {
        throw new Error("这张图片超出原尺寸导出范围。请选择不超过 3200 万像素、长边不超过 10000 像素的图片。");
    }
}

// The three scanlines retain the unsharpened luminance until their neighbors have been processed.
function sharpenLuminance(pixels: Uint8ClampedArray, width: number, height: number, strength: number) {
    let previous = new Float32Array(width * 2);
    let current = new Float32Array(width * 2);
    let next = new Float32Array(width * 2);
    const luminance = new Float32Array(width);
    const weights = new Float32Array(width);

    const summarize = (row: number, result: Float32Array) => {
        for (let x = 0; x < width; x++) {
            const offset = (row * width + x) * 4;
            weights[x] = pixels[offset + 3] / 255;
            luminance[x] = luma(pixels[offset], pixels[offset + 1], pixels[offset + 2]) * weights[x];
        }
        for (let x = 0; x < width; x++) {
            const before = Math.max(0, x - 1);
            const after = Math.min(width - 1, x + 1);
            result[x * 2] = luminance[before] + 2 * luminance[x] + luminance[after];
            result[x * 2 + 1] = weights[before] + 2 * weights[x] + weights[after];
        }
    };

    summarize(0, current);
    previous.set(current);
    summarize(Math.min(1, height - 1), next);
    for (let row = 0; row < height; row++) {
        for (let x = 0; x < width; x++) {
            const index = x * 2;
            const offset = (row * width + x) * 4;
            if (!pixels[offset + 3]) continue;
            const weight = previous[index + 1] + 2 * current[index + 1] + next[index + 1];
            if (!weight) continue;
            const localMean = (previous[index] + 2 * current[index] + next[index]) / weight;
            const contrast = luma(pixels[offset], pixels[offset + 1], pixels[offset + 2]) - localMean;
            const delta = Math.sign(contrast) * Math.max(0, Math.abs(contrast) - 1.5) * strength;
            for (let channel = 0; channel < 3; channel++) pixels[offset + channel] += delta;
        }
        if (row + 1 < height) {
            const buffer = previous;
            previous = current;
            current = next;
            next = buffer;
            if (row + 2 < height) summarize(row + 2, next);
            else next.set(current);
        }
    }
}

export function enhanceTexturePixels(pixels: Uint8ClampedArray, width: number, height: number, settings: TextureAdjustments) {
    const { brightness, contrast, saturate, detail } = settings;
    if (brightness !== DEFAULT_COLOR_GRADE.brightness || contrast !== DEFAULT_COLOR_GRADE.contrast || saturate !== DEFAULT_COLOR_GRADE.saturate) {
        const saturation = saturate / 100;
        const scale = brightness * contrast / 10000;
        const offset = 128 * (1 - contrast / 100);
        for (let i = 0; i < pixels.length; i += 4) {
            if (!pixels[i + 3]) continue;
            const red = clampChannel(pixels[i] * scale + offset);
            const green = clampChannel(pixels[i + 1] * scale + offset);
            const blue = clampChannel(pixels[i + 2] * scale + offset);
            const light = luma(red, green, blue);
            pixels[i] = light + (red - light) * saturation;
            pixels[i + 1] = light + (green - light) * saturation;
            pixels[i + 2] = light + (blue - light) * saturation;
        }
    }
    if (detail) sharpenLuminance(pixels, width, height, detail / 75);
}

export function drawEnhancedTexture(
    canvas: HTMLCanvasElement,
    image: HTMLImageElement,
    settings: TextureAdjustments,
    maximumEdge?: number,
) {
    const { naturalWidth, naturalHeight } = image;
    if (maximumEdge === undefined) validateTextureDimensions(naturalWidth, naturalHeight);
    const scale = maximumEdge === undefined ? 1 : Math.min(1, maximumEdge / Math.max(naturalWidth, naturalHeight));
    canvas.width = Math.max(1, Math.round(naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(naturalHeight * scale));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("无法创建图片处理画布。");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    enhanceTexturePixels(pixels.data, canvas.width, canvas.height, settings);
    context.putImageData(pixels, 0, 0);
}
