import { videoFrameFetchCredentials } from "@/lib/canvas/canvas-video-frame";
import { getCachedResourceBlob } from "@/services/resource-blob-cache";
import type { ToolInput } from "./tools-media";

export async function readToolSource(input: ToolInput, storageKey: string, signal?: AbortSignal) {
    if (storageKey) {
        const resource = await getCachedResourceBlob(storageKey);
        if (resource?.size) return resource;
        throw new Error("无法读取素材原件，请重新选择素材");
    }
    const response = await fetch(input.url, { credentials: videoFrameFetchCredentials(input.url), signal }).catch(() => {
        signal?.throwIfAborted();
        throw new Error("无法读取媒体文件，请重新选择素材");
    });
    if (!response.ok) throw new Error(`媒体读取失败（HTTP ${response.status}）`);
    const blob = await response.blob();
    if (!blob.size) throw new Error("媒体文件为空，请重新选择素材");
    return blob;
}
