import { reconstructDualBackground, validateDualBackgroundSize, type DualBackgroundOptions } from "./tool-dual-background-pixels";

type Size = { width: number; height: number };

export function imageSize(image: HTMLImageElement): Size {
    return { width: image.naturalWidth, height: image.naturalHeight };
}

function drawingCanvas({ width, height }: Size) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("当前浏览器无法处理图片。");
    return { canvas, context };
}

function pngBlob(canvas: HTMLCanvasElement) {
    return new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob) => {
            if (blob) resolve(blob);
            else reject(new Error("无法生成 PNG。"));
        }, "image/png");
    });
}

async function recoverPixels(black: ImageData, white: ImageData, options: DualBackgroundOptions, signal: AbortSignal) {
    signal.throwIfAborted();
    if (typeof Worker === "undefined") {
        reconstructDualBackground(black.data, white.data, black, options);
        return black;
    }
    const worker = new Worker(new URL("./tool-dual-background-worker.ts", import.meta.url), { type: "module" });
    let cancel: (() => void) | undefined;
    try {
        return await new Promise<ImageData>((resolve, reject) => {
            cancel = () => reject(signal.reason || new DOMException("已取消", "AbortError"));
            signal.addEventListener("abort", cancel, { once: true });
            worker.onmessage = ({ data }: MessageEvent<{ image?: ImageData; error?: string }>) => {
                if (data.image) resolve(data.image);
                else reject(new Error(data.error || "未收到处理结果。"));
            };
            worker.onerror = () => reject(new Error("无法启动本地抠图。"));
            worker.onmessageerror = () => reject(new Error("无法读取本地抠图结果。"));
            worker.postMessage({ black, white, options }, [black.data.buffer, white.data.buffer]);
        });
    } finally {
        if (cancel) signal.removeEventListener("abort", cancel);
        worker.terminate();
    }
}

export async function recoverTransparentImage(black: HTMLImageElement, white: HTMLImageElement, options: DualBackgroundOptions, signal: AbortSignal) {
    const size = imageSize(black);
    validateDualBackgroundSize(size, imageSize(white));
    const { canvas, context } = drawingCanvas(size);
    const { width, height } = size;
    context.drawImage(black, 0, 0, width, height);
    const blackPixels = context.getImageData(0, 0, width, height);
    context.clearRect(0, 0, width, height);
    context.drawImage(white, 0, 0, width, height);
    const result = await recoverPixels(blackPixels, context.getImageData(0, 0, width, height), options, signal);
    signal.throwIfAborted();
    context.putImageData(result, 0, 0);
    return pngBlob(canvas);
}

export async function createAlphaPreview(result: HTMLImageElement) {
    const { width, height } = imageSize(result);
    const scale = Math.min(1, 1280 / Math.max(width, height));
    const size = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
    const { canvas, context } = drawingCanvas(size);
    context.drawImage(result, 0, 0, size.width, size.height);
    const pixels = context.getImageData(0, 0, size.width, size.height);
    for (let i = 0; i < pixels.data.length; i += 4) {
        const alpha = pixels.data[i + 3];
        pixels.data[i] = alpha;
        pixels.data[i + 1] = alpha;
        pixels.data[i + 2] = alpha;
        pixels.data[i + 3] = 255;
    }
    context.putImageData(pixels, 0, 0);
    return { file: await pngBlob(canvas), width, height };
}
