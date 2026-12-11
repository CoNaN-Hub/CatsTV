import { firstKnownMediaMimeType, mediaFileExtension, sanitizeDownloadFileName } from "@/lib/canvas/canvas-media-download";
import { videoFrameFetchCredentials } from "@/lib/canvas/canvas-video-frame";
import { getResourceBlob, resourceStorageKey } from "@/services/api/resources";
import { getMediaBlob, resolveMediaUrl, uploadMediaFile } from "@/services/file-storage";
import { getImageBlob, resolveImageUrl } from "@/services/image-storage";
import { persistWorkspaceAssetLink } from "@/services/workspace-asset-repository";
import { useAssetStore } from "@/stores/use-asset-store";

import type { AiToolResult, ToolSource } from "../tools-ai-contract";
import { createToolResultSaver } from "../tools-delivery";

const fileKindRules: readonly [AiToolResult["kind"], RegExp, RegExp][] = [
    ["image", /^image\//, /\.(png|jpe?g|webp|gif|bmp|avif|svg)$/i],
    ["video", /^video\//, /\.(mp4|webm|mov|m4v|mkv|avi)$/i],
    ["audio", /^audio\//, /\.(wav|mp3|m4a|flac|aac|ogg|opus)$/i],
    ["text", /^text\/(plain|markdown|vtt)$/, /\.(md|txt|srt|vtt)$/i],
];

export async function getAtelierInputFile(source: ToolSource, signal: AbortSignal): Promise<File> {
    const storageKey = source.resourceId ? resourceStorageKey(source.resourceId) : source.storageKey;
    const readCached = source.kind === "image" ? getImageBlob : getMediaBlob;
    let blob = source.file ?? (storageKey ? await readCached(storageKey).catch(() => null) : null);
    signal.throwIfAborted();
    if (!blob?.size && source.resourceId) {
        blob = await getResourceBlob(resourceStorageKey(source.resourceId), { signal });
    } else if (!blob?.size) {
        const resolveUrl = source.kind === "image" ? resolveImageUrl : resolveMediaUrl;
        const url = await resolveUrl(source.storageKey, source.url);
        signal.throwIfAborted();
        if (url) {
            const response = await fetch(url, { signal, credentials: videoFrameFetchCredentials(url) });
            if (response.ok) blob = await response.blob();
        }
    }
    if (!blob?.size) throw new Error("无法读取素材原件，请重新选择素材。");
    const mimeType = firstKnownMediaMimeType(blob.type, source.mimeType) || blob.type || source.mimeType || "";
    let name = sanitizeDownloadFileName(source.file?.name || source.name);
    const extension = mediaFileExtension(mimeType, source.url);
    if (extension && mediaFileExtension(undefined, name) !== extension) {
        if (mediaFileExtension(undefined, name)) name = name.slice(0, name.lastIndexOf("."));
        name = `${name}.${extension}`;
    }
    return new File([blob], name, { type: mimeType, lastModified: source.file?.lastModified });
}

export function readOutputFiles(payload: unknown): File[] {
    const files = (payload as { files?: unknown } | null)?.files;
    if (!Array.isArray(files) || !files.length || files.length > 200 || files.some((file) => !(file instanceof File) || !file.size)) {
        throw new Error("工具没有返回可保存的文件。");
    }
    return files;
}

export function createAtelierResultSaver() {
    const saver = createToolResultSaver();
    const modelAssets = new WeakMap<File, string>();
    const receivedFiles = new Map<string, File>();

    async function persistentFile(file: File) {
        // Each MessagePort delivery creates a new File wrapper for the same output.
        if (!crypto.subtle || file.size > 64 * 1024 * 1024) return file;
        const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
        const key = `${file.name}:${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
        const previous = receivedFiles.get(key);
        if (previous) return previous;
        receivedFiles.set(key, file);
        return file;
    }

    return async (files: File[]): Promise<string[]> => {
        const resultIds: string[] = [];
        for (const output of files) {
            const file = await persistentFile(output);
            const rule = fileKindRules.find(([, mime, extension]) => mime.test(file.type) || extension.test(file.name));
            if (rule) {
                resultIds.push(await saver.save({ file, kind: rule[0] }));
                continue;
            }
            if (!/\.glb$/i.test(file.name)) throw new Error(`${file.name} 可从工作台导出。素材库目前接收图片、视频、音频、文本和 GLB。`);
            const store = useAssetStore.getState();
            let id = modelAssets.get(file);
            if (!id) {
                const uploaded = await uploadMediaFile(file, "model");
                if (uploaded.pendingRemoteUpload) throw new Error("模型文件仍在保存。");
                id = store.addAsset({
                    kind: "model", title: file.name.replace(/\.glb$/i, ""), source: "工具箱", coverUrl: "",
                    tags: [], category: "material", status: "confirmed",
                    data: { url: uploaded.url, storageKey: uploaded.storageKey, bytes: uploaded.bytes, mimeType: uploaded.mimeType, fileName: file.name },
                });
                modelAssets.set(file, id);
            }
            const asset = useAssetStore.getState().assets.find((item) => item.id === id);
            if (!asset) throw new Error("找不到待保存的模型素材。");
            await persistWorkspaceAssetLink({ asset });
            resultIds.push(id);
        }
        return resultIds;
    };
}
