import { nanoid } from "nanoid";
import { imageMetadata, videoMetadata } from "@/lib/canvas/canvas-generation-task-sync";
import { fitNodeSize } from "@/lib/canvas/canvas-node-size";
import { mediaResultMetadata } from "@/lib/canvas/canvas-node-semantics";
import { createCanvasNode } from "@/lib/canvas/canvas-project-domain";
import { captureVideoPoster } from "@/lib/video-poster";
import { resourceFileUrl, resourceStorageKey, uploadResourceFile } from "@/services/api/resources";
import { uploadMediaFile } from "@/services/file-storage";
import { uploadImage } from "@/services/image-storage";
import { CanvasNodeType } from "@/types/canvas";
import { imageInfo, usePrevisIndexedDB } from "./assets-storage";

type LabeledFile = { file: File; label: string };
export type PrevisBundle = {
    overview?: LabeledFile;
    sheet?: LabeledFile;
    script?: string;
    subtitles?: { start: number; end: number; text: string }[];
    previs?: LabeledFile;
    shots: { frame?: LabeledFile; views?: LabeledFile; clip?: LabeledFile }[];
};
export type MediaKey = "overview" | "sheet" | "previs" | "frame" | "views" | "clip";

async function videoInfo(blob: Blob, signal: AbortSignal) {
    const url = URL.createObjectURL(blob);
    try {
        const { width, height, durationMs } = await captureVideoPoster(url, { signal });
        return { width, height, durationMs };
    } finally {
        URL.revokeObjectURL(url);
    }
}

async function persistFile(file: File, video: boolean, signal: AbortSignal) {
    signal.throwIfAborted();
    // A File from the studio iframe doesn't pass the host's instanceof File test.
    const local = new File([file], file.name, { type: file.type });
    if (!local.size) throw new Error(`${file.name} 没有生成内容`);
    if (await usePrevisIndexedDB(signal)) {
        return video ? videoMetadata(await uploadMediaFile(local, "video")) : imageMetadata(await uploadImage(local));
    }
    // Desktop and hosted exports can be large. Use the cancellable, chunk-aware
    // uploader directly. The canvas hydrates missing video posters on display.
    const meta = video ? await videoInfo(local, signal) : await imageInfo(local);
    const resource = await uploadResourceFile(local, video ? "video" : "image", {
        ...meta, fileName: file.name, idempotencyKey: `previs:${nanoid()}`,
    }, undefined, signal);
    const stored = {
        ...meta, storageKey: resourceStorageKey(resource.id), url: resource.publicUrl || resourceFileUrl(resource.id),
        bytes: resource.size || file.size, mimeType: resource.mimeType || file.type,
    };
    return video ? videoMetadata(stored) : imageMetadata(stored);
}

export async function previsMediaNode(kind: MediaKey, entry: LabeledFile, signal: AbortSignal) {
    const video = kind === "clip" || kind === "previs";
    const data = await persistFile(entry.file, video, signal);
    signal.throwIfAborted();
    const size = fitNodeSize(data.naturalWidth || 1280, data.naturalHeight || 720, 520, 400);
    const node = createCanvasNode(video ? CanvasNodeType.Video : CanvasNodeType.Image, { x: 0, y: 0 }, mediaResultMetadata("derived", {
        ...data, assetTags: ["白模预演", entry.label], workflowKind: video ? "reference_video" : "reference_set",
    }), size);
    return { ...node, title: entry.label };
}
