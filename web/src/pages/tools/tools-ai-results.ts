import { mediaFileExtension, sanitizeDownloadFileName } from "@/lib/canvas/canvas-media-download";
import { parseBackendGenerationResult } from "@/services/api/generation-task";
import { getResourceBlob, resourceIdFromStorageKey } from "@/services/api/resources";
import type { GenerationTask } from "@/services/api/task-center";
import type { AiToolResult } from "./tools-ai-contract";

export async function mediaResultsFromTask(task: GenerationTask, kind: "image" | "video", signal: AbortSignal): Promise<AiToolResult[]> {
    const result = parseBackendGenerationResult(task);
    const media = kind === "image" ? result.images ?? [] : [result.video];
    const entries = media.flatMap((item, index) => item ? [{ item, index }] : []);
    const label = kind === "image" ? "图片" : "视频";
    if (!entries.length) throw new Error(`任务没有返回${label}`);

    return Promise.all(entries.map(async ({ item, index }) => {
        const resourceId = resourceIdFromStorageKey(item.storageKey) || undefined;
        const output = task.outputs?.find((entry) => entry.mediaType === kind && entry.outputIndex === index);
        let blob: Blob | null = null;
        if (resourceId && item.storageKey) {
            blob = await getResourceBlob(item.storageKey, { signal });
        } else if (item.dataUrl?.startsWith(`data:${kind}/`)) {
            const response = await fetch(item.dataUrl, { signal, credentials: "omit" });
            if (response.ok) blob = await response.blob();
        }
        signal.throwIfAborted();
        if (!blob?.size) throw new Error(`无法读取任务生成的${label}`);

        const type = blob.type.startsWith(`${kind}/`) ? blob.type : item.mimeType || blob.type;
        const extension = mediaFileExtension(type) || (kind === "image" ? "png" : "mp4");
        const title = sanitizeDownloadFileName(task.prompt, label);
        const file = new File([blob], `${title}${entries.length > 1 ? `-${index + 1}` : ""}.${extension}`, { type });
        return { file, kind, taskId: task.id, resourceId, assetId: output?.materializedAssetId };
    }));
}
