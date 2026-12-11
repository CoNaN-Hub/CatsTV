import { CANVAS_GRID_SPLIT_MAX, isValidGridSplit } from "@/lib/canvas/canvas-grid-split";
import { cropDataUrl, MAX_UPSCALE_LONG_EDGE, splitDataUrl, upscaleDataUrl, type ImageCropRect } from "@/lib/canvas/canvas-image-data";
import { captureVideoFrames, videoFrameFetchCredentials } from "@/lib/canvas/canvas-video-frame";
import { getResourcePlaybackBlob, ownedResourceIdFromMediaRef, resourceStorageKey } from "@/services/api/resources";
import { getCachedResourceBlob } from "@/services/resource-blob-cache";
import { MAX_TOOL_VIDEO_FRAMES } from "./video-frame-selection";

export type ToolKind = "image-crop" | "image-resize" | "image-grid" | "video-frame" | "video-separate";

export type ToolInput = {
    url: string;
    kind: "image" | "video";
    name: string;
    resourceId?: string;
    width?: number;
    height?: number;
    durationMs?: number;
};

export type ToolOptions = {
    crop: ImageCropRect;
    longEdge: number;
    rows: number;
    columns: number;
    seconds: number;
    frameTimesMs?: number[];
    separatedOutputs?: Array<"video" | "audio">;
};

export type ToolResult = { file: File; kind: "image" | "video" | "audio" };

async function readSource(input: ToolInput, storageKey: string) {
    if (storageKey) {
        const resource = await getCachedResourceBlob(storageKey);
        if (resource?.size) return resource;
        throw new Error("无法读取素材原件，请重新选择素材");
    }
    const response = await fetch(input.url, { credentials: videoFrameFetchCredentials(input.url) }).catch(() => {
        throw new Error("无法读取媒体文件，请重新选择素材");
    });
    if (!response.ok) throw new Error(`媒体读取失败（HTTP ${response.status}）`);
    const blob = await response.blob();
    if (!blob.size) throw new Error("媒体文件为空，请重新选择素材");
    return blob;
}

function fileResult(blob: Blob, name: string, kind: ToolResult["kind"]): ToolResult {
    return { file: new File([blob], name, { type: blob.type }), kind };
}

async function pngResult(dataUrl: string, name: string) {
    if (!dataUrl.startsWith("data:image/png;base64,")) throw new Error("图片处理失败，无法编码 PNG");
    const response = await fetch(dataUrl, { credentials: "omit" });
    if (!response.ok) throw new Error("图片处理失败，无法读取 PNG");
    return fileResult(await response.blob(), name, "image");
}

function validateOptions(tool: ToolKind, options: ToolOptions) {
    if (tool === "image-crop") {
        const { x, y, width, height } = options.crop;
        if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width <= 0 || height <= 0
            || x + width > 1 + Number.EPSILON || y + height > 1 + Number.EPSILON) {
            throw new Error("裁剪范围须在图片内，且宽高须大于 0");
        }
    } else if (tool === "image-resize") {
        if (!Number.isInteger(options.longEdge) || options.longEdge < 1 || options.longEdge > MAX_UPSCALE_LONG_EDGE) {
            throw new Error(`长边须为 1–${MAX_UPSCALE_LONG_EDGE} 之间的整数`);
        }
    } else if (tool === "image-grid") {
        const { rows, columns } = options;
        if (![rows, columns].every((value) => Number.isInteger(value) && value >= 1 && value <= CANVAS_GRID_SPLIT_MAX)
            || !isValidGridSplit({ rows, columns })) {
            throw new Error(`行数和列数须为 1–${CANVAS_GRID_SPLIT_MAX} 之间的整数，至少切出两张图片`);
        }
    } else if (tool === "video-frame") {
        const times = options.frameTimesMs ?? [options.seconds * 1000];
        if (!times.length || times.length > MAX_TOOL_VIDEO_FRAMES || times.some((time) => !Number.isFinite(time) || time < 0)) {
            throw new Error(`请选择 1–${MAX_TOOL_VIDEO_FRAMES} 个有效的取帧时间点`);
        }
    } else if (tool === "video-separate" && options.separatedOutputs?.length === 0) {
        throw new Error("请至少保留一种输出");
    }
}

async function captureFrames(blob: Blob, storageKey: string, timesMs: number[]) {
    try {
        return await captureVideoFrames(blob, timesMs);
    } catch (error) {
        const playback = storageKey ? await getResourcePlaybackBlob(storageKey).catch(() => null) : null;
        if (!playback?.size) throw error;
        return captureVideoFrames(playback, timesMs);
    }
}

async function separateVideo(source: string, name: string, outputs: NonNullable<ToolOptions["separatedOutputs"]>, durationMs?: number, onProgress?: (message: string) => void) {
    const { extractVideoAudio, removeAudioFromVideo } = await import("@/lib/canvas/canvas-video-segment");
    const results: ToolResult[] = [];
    if (outputs.includes("video")) {
        onProgress?.("正在生成无声视频");
        const video = await removeAudioFromVideo({ url: source }, undefined, durationMs);
        results.push(fileResult(video, `${name}-无声视频.mp4`, "video"));
    }
    if (outputs.includes("audio")) {
        onProgress?.("正在提取音轨");
        const audio = await extractVideoAudio({ url: source }, undefined, durationMs, ({ phase }) => {
            if (phase === "loading") onProgress?.("正在加载视频处理组件");
            if (phase === "encoding") onProgress?.("正在提取音轨");
        });
        results.push(fileResult(audio, `${name}-音轨.${audio.type === "audio/wav" ? "wav" : "mp3"}`, "audio"));
    }
    return results;
}

export async function runMediaTool(tool: ToolKind, input: ToolInput, options: ToolOptions, onProgress?: (message: string) => void): Promise<ToolResult[]> {
    const expectedKind = tool.startsWith("image-") ? "image" : "video";
    if (input.kind !== expectedKind) throw new Error(expectedKind === "image" ? "请选择图片素材" : "请选择视频素材");
    validateOptions(tool, options);
    const id = input.resourceId || ownedResourceIdFromMediaRef(undefined, input.url);
    const storageKey = id ? resourceStorageKey(id) : "";
    const name = input.name.replace(/\.[a-z0-9]{1,8}$/i, "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").trim() || (expectedKind === "image" ? "图片" : "视频");
    onProgress?.("正在读取素材");
    const blob = await readSource(input, storageKey);
    if (tool === "video-frame") {
        onProgress?.("正在定位视频画面");
        const { frames, failures } = await captureFrames(blob, storageKey, options.frameTimesMs ?? [Math.round(options.seconds * 1000)]);
        if (failures.length) throw new Error(`有 ${failures.length} 个时间点无法截帧。${failures[0].error}`);
        return frames.map((frame) => fileResult(frame.blob, `${name}-取帧-${frame.timeMs}ms.png`, "image"));
    }

    const source = URL.createObjectURL(blob);
    try {
        switch (tool) {
            case "image-crop":
                onProgress?.("正在裁剪图片");
                return [await pngResult(await cropDataUrl(source, options.crop), `${name}-裁剪.png`)];
            case "image-resize":
                onProgress?.("正在调整图片尺寸");
                return [await pngResult(await upscaleDataUrl(source, { targetLongEdge: options.longEdge, algorithm: "high" }), `${name}-${options.longEdge}px.png`)];
            case "image-grid": {
                onProgress?.("正在切分图片");
                const pieces = await splitDataUrl(source, options);
                return await Promise.all(pieces.map((piece) => pngResult(piece.dataUrl, `${name}-宫格-${piece.row + 1}-${piece.column + 1}.png`)));
            }
            case "video-separate":
                return await separateVideo(source, name, options.separatedOutputs ?? ["video", "audio"], input.durationMs, onProgress);
        }
    } finally {
        URL.revokeObjectURL(source);
    }
}
