import JSZip from "jszip";
import { convertImageFile, imageConversionFormats, imageConversionName, type ImageConversionFormat } from "../src/pages/tools/file-conversion-image";
import { drawEnhancedTexture, enhanceTexturePixels, resolveTextureSettings, textureAdjustments, type TextureStyle } from "../src/pages/tools/tool-texture-enhance-render";

type OperationStatus = { taskId?: string; isCurrent?: () => boolean; onProgress?: (progress: number, message?: string) => void };
type ConversionOptions = { operation: string; target: string; width: number; quality: number };
type ConvertedFile = { path: string; name: string; mimeType: string; mediaType: "image" | "video" | "audio" | "file"; bytes: number };
type ConversionRow = { id: string; name: string; sources: string[]; state: "completed" | "failed"; outputs: ConvertedFile[]; error?: string };
type ConversionBatch = { id: string; options: ConversionOptions; rows: ConversionRow[]; createdAt: number };

const browserRoot = "Cat‘s TV · 浏览器";
const files = new Map<string, File>();
const active = new Map<string, AbortController>();
let conversionHistory: ConversionBatch[] = [];

const localConversionUrl = "/atelier-tools/file-convert";
type LocalConverters = { images?: boolean; pdf?: boolean; ffmpeg?: boolean; libreoffice?: boolean; tables?: boolean; archives?: boolean; archiveRead?: boolean; archiveWrite?: boolean };
let localConverters: Promise<LocalConverters> | undefined;

function probeNativeConverters(force = false) {
    if (!localConverters || force) {
        localConverters = fetch(localConversionUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
        }).then(response => response.ok ? response.json() as Promise<LocalConverters> : {}).catch(() => ({}));
    }
    return localConverters;
}

function nativeTargets(extension: string, converters: LocalConverters) {
    if (["jpg", "jpeg", "png", "webp", "bmp", "tiff", "ico", "heic", "heif", "gif"].includes(extension)) {
        return converters.images ? ["jpg", "png", "webp", "bmp", "tiff", "ico", "pdf"] : Object.keys(imageConversionFormats);
    }
    if (extension === "pdf") return converters.pdf ? ["pdf", "png", "jpg", "txt", "docx"] : [];
    if (["mp4", "mov", "mkv", "avi", "webm"].includes(extension)) return converters.ffmpeg ? ["mp4", "webm", "gif", "mp3", "wav"] : [];
    if (["mp3", "wav", "flac", "aac", "m4a", "ogg"].includes(extension)) return converters.ffmpeg ? ["mp3", "wav", "flac", "m4a", "ogg"] : [];
    if (["csv", "tsv", "xlsx"].includes(extension)) return [
        ...(converters.tables ? ["xlsx", "csv", "tsv"] : []),
        ...(converters.libreoffice ? ["pdf", "png", "jpg"] : []),
    ];
    if (["doc", "docx", "xls", "ppt", "pptx"].includes(extension)) return converters.libreoffice
        ? ["pdf", "png", "jpg", ...(extension === "doc" ? ["docx"] : extension === "xls" ? ["xlsx", "csv", "tsv"] : [])] : [];
    if (["zip", "tar", "tgz", "7z", "rar"].includes(extension)) {
        const readable = /^(7z|rar)$/.test(extension) ? converters.archiveRead : converters.archives;
        return readable ? ["folder", "zip", ...(converters.archiveWrite ? ["7z"] : [])] : [];
    }
    return [];
}

function checkCurrent(status?: OperationStatus) {
    if (status?.isCurrent?.() === false) throw new DOMException("处理已取消", "AbortError");
}

function canvasPng(canvas: HTMLCanvasElement) {
    return new Promise<Blob>((resolve, reject) => canvas.toBlob(
        blob => blob ? resolve(blob) : reject(new Error("无法编码 PNG 图片。")), "image/png",
    ));
}

async function withImage<T>(blob: Blob, useImage: (image: HTMLImageElement) => T | Promise<T>) {
    const url = URL.createObjectURL(blob);
    try {
        const image = new Image();
        image.src = url;
        await image.decode();
        return await useImage(image);
    } finally {
        URL.revokeObjectURL(url);
    }
}

export function browserWashStatus() {
    return Promise.resolve({ root: browserRoot, imageWashMissingFiles: [] });
}

export async function browserWash(_config: unknown, file: Blob, settings: { style: TextureStyle | "default"; intensity: number }, status?: OperationStatus) {
    checkCurrent(status);
    status?.onProgress?.(5);
    const style = settings.style === "default" ? "balanced" : settings.style;
    const resolved = resolveTextureSettings(style, settings.intensity * 100, textureAdjustments);
    const output = await withImage(file, async (image) => {
        const canvas = document.createElement("canvas");
        drawEnhancedTexture(canvas, image, resolved);
        return canvasPng(canvas);
    });
    checkCurrent(status);
    status?.onProgress?.(100);
    return output;
}

const localUpscaleUrl = "/atelier-tools/image-upscale";
let realEsrganReady = false;
let creativeUpscaleReady = false;
const creativeUpscaleLabel = "FLUX.2 Klein 4B";
type UpscaleOptions = {
    engine: string; scale: string; strength: number; detail: number; optimization: string; upscaler: string;
    style: string; prompt: string; creativity: number; similarity: number; structure: number;
    detailRepair: number; tile: number; seed: number;
};

export function browserUpscaleLabel() {
    return realEsrganReady ? "Real-ESRGAN" : "浏览器高质量插值";
}

export async function browserUpscaleStatus(action: string) {
    if (action === "local_models_status") {
        const health = await fetch(localUpscaleUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
        }).then(response => response.ok ? response.json() : null).catch(() => null);
        realEsrganReady = health?.ready === true;
        creativeUpscaleReady = health?.creativeReady === true;
        return {
            imageUpscaleCacheRoot: realEsrganReady ? "Cat‘s TV · 本地 Real-ESRGAN" : browserRoot,
            imageUpscaleFaithfulReady: realEsrganReady,
            imageUpscaleCreativeSupported: creativeUpscaleReady,
            hardware: { gpuName: creativeUpscaleReady ? "Apple MLX" : browserUpscaleLabel(), error: "" },
        };
    }
    if (action === "image_upscale_install" || action === "image_upscale_install_cancel") return;
    if (action === "image_upscale_install_status") {
        return { phase: "ready", message: browserUpscaleLabel() + "已就绪", receivedBytes: 0, totalBytes: 0 };
    }
    throw new Error("浏览器无需安装或配置模型。");
}

async function upscaleLocally(
    file: Blob, target: { width: number; height: number }, options: UpscaleOptions, creative: boolean, status: OperationStatus,
) {
    const input = new FormData();
    input.set("image", file);
    input.set("width", String(target.width));
    input.set("height", String(target.height));
    input.set("model", options.upscaler === "anime" ? "anime" : "general");
    input.set("engine", creative ? "creative" : "faithful");
    if (creative) {
        for (const name of ["style", "prompt", "optimization", "creativity", "similarity", "structure", "detailRepair", "seed"] as const) {
            input.set(name, String(options[name]));
        }
        input.set("resolution", String(options.tile));
    }
    const controller = new AbortController();
    const cancel = (event: Event) => {
        if (status.taskId && (event as CustomEvent<{ taskId?: string }>).detail?.taskId === status.taskId) controller.abort();
    };
    window.addEventListener("cancelPolling", cancel);
    try {
        const response = await fetch(localUpscaleUrl, { method: "POST", body: input, signal: controller.signal });
        if (!response.ok) {
            const body = await response.json().catch(() => ({}));
            throw new Error(body.error || "本地放大未返回结果。");
        }
        const engine = creative ? "FLUX.2-klein-4B" : "Real-ESRGAN";
        if (response.headers.get("X-BeefTV-Upscale-Backend") !== engine) throw new Error("本地放大结果缺少模型标识。");
        return response.blob();
    } finally {
        window.removeEventListener("cancelPolling", cancel);
    }
}

export async function browserUpscale(
    file: Blob,
    options: UpscaleOptions,
    status: OperationStatus,
    resolveTarget: (width: number, height: number, scale: string) => { width: number; height: number },
) {
    checkCurrent(status);
    const creative = options.engine === "creative" && options.optimization !== "poster" && options.creativity > -10;
    if (creative && !creativeUpscaleReady) throw new Error("本机创意放大模型尚未就绪。");
    const label = creative ? creativeUpscaleLabel : browserUpscaleLabel();
    status?.onProgress?.(5, "准备" + label);
    const target = await withImage(file, image => resolveTarget(image.naturalWidth, image.naturalHeight, options.scale));
    const source = realEsrganReady ? await upscaleLocally(file, target, options, creative, status) : file;
    checkCurrent(status);
    const output = await withImage(source, async (image) => {
        const canvas = document.createElement("canvas");
        canvas.width = target.width;
        canvas.height = target.height;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) throw new Error("无法创建浏览器画布。");
        context.imageSmoothingQuality = "high";
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const weights: Record<string, number> = { fidelity: 6, denoise: 10, balanced: 15, deblur: 32, poster: 22 };
        const preset = creative ? 0 : (weights[options.optimization] ?? 15) * options.strength;
        const detail = Math.min(100, (preset + options.detail * 50) * (options.upscaler === "anime" ? 0.8 : 1));
        if (detail) {
            const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
            enhanceTexturePixels(pixels.data, canvas.width, canvas.height, { brightness: 100, contrast: 100, saturate: 100, detail });
            context.putImageData(pixels, 0, 0);
        }
        return canvasPng(canvas);
    });
    checkCurrent(status);
    status?.onProgress?.(100, "已完成" + label);
    return output;
}

export function browserFileConversionAvailable() {
    return true;
}

export function browserStageFiles(inputs: File[]) {
    return inputs.map(file => {
        const path = `${crypto.randomUUID()}/${file.name.replace(/[\\/]/g, "_")}`;
        files.set(path, file);
        return path;
    });
}

export function browserOpenFiles() {
    return new Promise<string[]>((resolve) => {
        const input = document.createElement("input");
        input.type = "file";
        input.multiple = true;
        input.addEventListener("change", () => resolve(browserStageFiles(Array.from(input.files || []))), { once: true });
        input.addEventListener("cancel", () => resolve([]), { once: true });
        input.click();
    });
}

function requireFile(path: string) {
    const file = files.get(path);
    if (!file) throw new Error("此文件会话已结束，请重新导入。");
    return file;
}

export function browserConversionPreview(output: ConvertedFile) {
    return Promise.resolve(URL.createObjectURL(requireFile(output.path)));
}

export function browserReadConversion(path: string) {
    return requireFile(path).arrayBuffer().then(buffer => new Uint8Array(buffer));
}

export function browserSaveConversion(output: ConvertedFile) {
    const url = URL.createObjectURL(requireFile(output.path));
    const link = document.createElement("a");
    link.href = url;
    link.download = output.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return { path: output.name };
}

export function browserConvertedMedia(output: ConvertedFile) {
    return Promise.resolve({
        id: output.path,
        type: output.mediaType,
        url: URL.createObjectURL(requireFile(output.path)),
        file: requireFile(output.path),
        modelName: "文件转换 · 浏览器",
        studioTool: "file-convert",
        status: "completed",
        progress: 100,
        prompt: output.name,
    });
}

export function browserCancelConversion(id: string) {
    active.get(id)?.abort();
    return Promise.resolve();
}

function stageOutput(file: File): ConvertedFile {
    const [path] = browserStageFiles([file]);
    return {
        path,
        name: file.name,
        mimeType: file.type,
        mediaType: file.type.startsWith("image/") ? "image" : file.type.startsWith("video/") ? "video"
            : file.type.startsWith("audio/") ? "audio" : "file",
        bytes: file.size,
    };
}

function safeArchiveName(file: File, seen: Map<string, number>) {
    const name = file.name.replace(/[\\/]/g, "_") || "文件";
    const collision = seen.get(name) ?? 0;
    seen.set(name, collision + 1);
    return collision ? `${collision + 1}-${name}` : name;
}

async function toZip(paths: string[], signal: AbortSignal) {
    const zip = new JSZip();
    const seen = new Map<string, number>();
    for (const path of paths) {
        signal.throwIfAborted();
        const file = requireFile(path);
        zip.file(safeArchiveName(file, seen), await file.arrayBuffer());
    }
    const blob = await zip.generateAsync({ type: "blob", compression: "DEFLATE" }, () => signal.throwIfAborted());
    return [stageOutput(new File([blob], "转换文件.zip", { type: "application/zip" }))];
}

async function toImage(path: string, options: ConversionOptions, signal: AbortSignal) {
    if (!Object.hasOwn(imageConversionFormats, options.target)) throw new Error("浏览器图像转换支持 PNG、JPEG 和 WebP。");
    const file = requireFile(path);
    const format = options.target as ImageConversionFormat;
    const output = await convertImageFile(file, imageConversionName(file.name, format), {
        format,
        width: options.width,
        quality: options.quality,
        background: "#ffffff",
    }, signal);
    return [stageOutput(output.file)];
}

async function convertLocally(paths: string[], options: ConversionOptions, signal: AbortSignal) {
    const form = new FormData();
    form.set("options", JSON.stringify(options));
    for (const path of paths) {
        const file = requireFile(path);
        form.append("files", file, file.name);
    }
    const response = await fetch(localConversionUrl, { method: "POST", body: form, signal });
    if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "这项转换需要本机转换组件。");
    }
    const output = (await response.formData()).getAll("files");
    if (!output.length || !output.every(file => file instanceof File)) throw new Error("未收到转换后的文件。");
    return output.map(stageOutput);
}

type ConvertRequest =
    | { action: "health" | "history" | "install" }
    | { action: "inspect"; paths: string[] }
    | { action: "convert"; paths: string[]; options: ConversionOptions };

export async function browserConvert(request: ConvertRequest, id = crypto.randomUUID(), progress?: (status: { phase: string; completed: number; total: number }) => void) {
    if (request.action === "health" || request.action === "install") {
        const converters = await probeNativeConverters(true);
        return { engines: [
            { id: "filee", name: "图片、PDF 与压缩包", ready: true, source: "system", version: converters.pdf ? "本地 + 浏览器" : "浏览器" },
            { id: "ffmpeg", name: "FFmpeg", ready: Boolean(converters.ffmpeg), source: "system", version: "本机", bytes: 0 },
            { id: "libreoffice", name: "LibreOffice", ready: Boolean(converters.libreoffice), source: "system", version: "本机", bytes: 0 },
        ] };
    }
    if (request.action === "history") return conversionHistory;
    if (request.action === "inspect") {
        const converters = await probeNativeConverters();
        return request.paths.map(path => {
            const file = requireFile(path);
            const extension = file.name.split(".").at(-1)?.toLowerCase().replace("jpeg", "jpg") || "";
            return {
                path,
                name: file.name,
                extension,
                bytes: file.size,
                targets: nativeTargets(extension, converters),
            };
        });
    }
    if (request.action !== "convert") throw new Error("浏览器不支持此转换操作。");
    const controller = new AbortController();
    active.set(id, controller);
    try {
        const { options, paths } = request;
        const rows: ConversionRow[] = [];
        const jobs = ["pack-zip", "merge-pdf"].includes(options.operation) ? [paths] : paths.map(path => [path]);
        for (const sources of jobs) {
            const name = sources.map(path => requireFile(path).name).join("、");
            controller.signal.throwIfAborted();
            try {
                let outputs: ConvertedFile[];
                if (options.operation === "pack-zip") {
                    outputs = await toZip(sources, controller.signal);
                } else if (options.operation === "convert" && /\.(png|jpe?g|webp)$/i.test(name)
                    && Object.hasOwn(imageConversionFormats, options.target)) {
                    outputs = await toImage(sources[0], options, controller.signal);
                } else {
                    outputs = await convertLocally(sources, options, controller.signal);
                }
                rows.push({ id: crypto.randomUUID(), name, sources, state: "completed", outputs });
            } catch (error) {
                controller.signal.throwIfAborted();
                rows.push({ id: crypto.randomUUID(), name, sources, state: "failed", outputs: [],
                    error: error instanceof Error ? error.message : String(error) });
            }
            progress?.({ phase: "convert", completed: rows.length, total: jobs.length });
        }
        const batch: ConversionBatch = { id, options, rows, createdAt: Date.now() };
        conversionHistory = [batch, ...conversionHistory].slice(0, 20);
        const outputs = rows.flatMap(row => row.outputs.map(output => requireFile(output.path)));
        window.dispatchEvent(new CustomEvent("beeftv-atelier-exportable", { detail: { outputs } }));
        return batch;
    } finally {
        active.delete(id);
    }
}
