import { sanitizeDownloadFileName } from "@/lib/canvas/canvas-media-download";

export const imageConversionFormats = {
    png: { label: "PNG", mime: "image/png" },
    jpg: { label: "JPEG", mime: "image/jpeg" },
    webp: { label: "WebP", mime: "image/webp" },
} as const;

export type ImageConversionFormat = keyof typeof imageConversionFormats;
export type ImageConversionSettings = {
    format: ImageConversionFormat;
    width: number;
    quality: number;
    background: string;
};

async function withDecodedImage<T>(blob: Blob, signal: AbortSignal, run: (image: HTMLImageElement) => T | Promise<T>) {
    signal.throwIfAborted();
    const url = URL.createObjectURL(blob);
    try {
        const image = new Image();
        image.src = url;
        try { await image.decode(); }
        catch { throw new Error("无法解码此图片，请检查文件是否完整。"); }
        signal.throwIfAborted();
        if (!image.naturalWidth || !image.naturalHeight) throw new Error("无法读取图片尺寸。");
        return await run(image);
    } finally {
        URL.revokeObjectURL(url);
    }
}

function allocateCanvas(width: number, height: number) {
    if (width > 16_384 || height > 16_384 || width * height > 33_554_432) {
        throw new Error("导出图片过大，请设置较小的目标宽度。");
    }
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("当前环境无法转换图片。");
    return { canvas, context };
}

export async function inspectImageForConversion(blob: Blob, signal: AbortSignal) {
    return withDecodedImage(blob, signal, (image) => {
        const width = image.naturalWidth;
        const height = image.naturalHeight;
        const scale = Math.min(1, 96 / Math.max(width, height));
        const { canvas, context } = allocateCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        return { width, height, preview: canvas.toDataURL("image/png") };
    });
}

export function imageConversionName(name: string, format: ImageConversionFormat, uniqueSuffix = "") {
    const base = name.replace(/\.[a-z0-9]{1,9}$/i, "");
    const shortBase = (base || "图片").slice(0, 80 - uniqueSuffix.length);
    return sanitizeDownloadFileName(`${shortBase}${uniqueSuffix}.${format}`, "图片");
}

export async function convertImageFile(blob: Blob, outputName: string, settings: ImageConversionSettings, signal: AbortSignal) {
    if (!Number.isInteger(settings.width) || settings.width < 0 || settings.width > 16_384) {
        throw new Error("目标宽度须为 0～16384 之间的整数。");
    }
    return withDecodedImage(blob, signal, async (image) => {
        const width = settings.width || image.naturalWidth;
        const height = Math.max(1, Math.round(image.naturalHeight * width / image.naturalWidth));
        const { canvas, context } = allocateCanvas(width, height);
        if (settings.format === "jpg") {
            context.fillStyle = settings.background;
            context.fillRect(0, 0, width, height);
        }
        context.imageSmoothingQuality = "high";
        context.drawImage(image, 0, 0, width, height);
        const { mime, label } = imageConversionFormats[settings.format];
        const result = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, settings.quality / 100));
        signal.throwIfAborted();
        if (!result || result.type !== mime) throw new Error(`当前浏览器无法编码 ${label}。`);
        return { file: new File([result], outputName, { type: mime }), width, height };
    });
}
