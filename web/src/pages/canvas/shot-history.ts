import { buildImageHistoryItemFromMetadata, upsertCanvasImageHistory } from "@/lib/canvas/canvas-image-history";
import { geminiFlowShotExplorer } from "@/lib/creation-channels";
import { createClientId } from "@/lib/client-id";
import { getLocalCreation, localCreationReadDelay, submitLocalCreation } from "@/services/api/local-creation";
import { waitForRetryDelay } from "@/lib/retry-delay";
import { resourceFileUrl, resourceStorageKey } from "@/services/api/resources";
import type { CanvasNodeMetadata } from "@/types/canvas";

export function withShotHistory(meta: CanvasNodeMetadata, ids?: string[]): CanvasNodeMetadata {
    const source = meta.externalCreation;
    if (!ids?.length || source?.settings?.model !== geminiFlowShotExplorer) return meta;
    const externalCreation = { ...source, anglesSaved: true };
    const primary = buildImageHistoryItemFromMetadata({ ...meta, externalCreation, model: geminiFlowShotExplorer });
    if (!primary) return meta;
    let history = upsertCanvasImageHistory(meta.imageHistory, { ...primary, batchRunId: source.runId }, primary, { overwriteGeneration: true });
    for (const id of new Set(ids)) {
        const item = buildImageHistoryItemFromMetadata({
            storageKey: resourceStorageKey(id), content: resourceFileUrl(id),
            prompt: meta.prompt, externalCreation, model: geminiFlowShotExplorer,
        });
        history = upsertCanvasImageHistory(history, item && { ...item, batchRunId: source.runId }, primary);
    }
    return { ...meta, imageHistory: history, externalCreation };
}

async function fingerprint(id: string) {
    const response = await fetch(resourceFileUrl(id));
    if (!response.ok) throw new Error("原图读取失败");
    return new Uint8Array(await crypto.subtle.digest("SHA-256", await response.arrayBuffer())).join(",");
}

export async function recoverShots(canvasId: string, runId: string) {
    const original = await getLocalCreation(canvasId, runId);
    const { referenceNodeId, model } = original.settings ?? {};
    if (!original.resourceId || !original.prompt || !referenceNodeId || model !== geminiFlowShotExplorer ||
        original.provider !== "gemini-web" || original.kind !== "image") throw new Error("缺少镜头探索记录");
    if (original.angleIds?.length) return original.angleIds;
    const id = createClientId();
    let job = await submitLocalCreation(canvasId, "gemini-web", id, {
        existingMedia: true, originalJobId: runId, prompt: original.prompt, kind: "image", model, referenceNodeId,
    });
    const deadline = Date.now() + 90_000;
    let waitStarted: number | undefined;
    while (job.state === "running" && Date.now() < deadline) {
        await waitForRetryDelay(localCreationReadDelay(job, waitStarted));
        waitStarted = Date.now();
        job = await getLocalCreation(canvasId, id, undefined, true);
    }
    if (job.provider !== original.provider || job.kind !== original.kind || job.settings?.referenceNodeId !== referenceNodeId ||
        job.settings.model !== model) throw new Error("返回的镜头与原任务不匹配。");
    if (job.state !== "completed" || !job.resourceId || !job.angleIds?.length) throw new Error(job.detail || "未找到其他角度，请检查原对话和桥接版本。");
    const originalHash = await fingerprint(original.resourceId);
    const ids = [job.resourceId, ...job.angleIds];
    const hashes = await Promise.all(ids.map(fingerprint));
    if (!hashes.includes(originalHash)) throw new Error("候选图与当前生成记录不匹配。");
    return ids.filter((_, index) => hashes[index] !== originalHash);
}
