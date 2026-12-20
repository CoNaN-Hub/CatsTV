import { generationTaskMode } from "@/lib/canvas/canvas-generation-task-sync";
import type { LocalCreationHistoryItem } from "@/services/api/local-creation-history";
import type { GenerationTask } from "@/services/api/task-center";
import type { CanvasNodeData } from "@/types/canvas";
import { ownedResourceIdFromMediaRef, resourceIdFromStorageKey, resourceStorageKey, type RemoteResource } from "@/services/api/resources";

const INSERTABLE_HISTORY_MODES = new Set(["image", "video", "audio"]);

// Only a card identity. Local runs have no /tasks entry. Their original
// provenance is carried through insertion without creating a task binding.
export type CanvasHistoryTask = GenerationTask & { localCreation?: LocalCreationHistoryItem };

export function localCreationHistoryTask(projectId: string, item: LocalCreationHistoryItem): CanvasHistoryTask {
    return {
        id: `local-media:${item.resourceId}`, projectId, localCreation: item,
        type: `canvas_${item.kind}`, status: "succeeded", attempts: 1,
        prompt: item.prompt, provider: item.provider, model: item.settings?.model,
        createdAt: item.createdAt, completedAt: item.createdAt, updatedAt: item.createdAt,
        outputs: [{ mediaType: item.kind, resourceId: item.resourceId, outputIndex: 0 }],
    };
}

export function localCreationHistoryDetail(
    summary: CanvasHistoryTask,
    media: Pick<RemoteResource, "id" | "kind" | "status" | "width" | "height" | "durationMs" | "size" | "mimeType">,
): CanvasHistoryTask {
    const item = summary.localCreation;
    if (!item || !item.runId || !item.resourceId || media.id !== item.resourceId || media.kind !== item.kind || media.status !== "ready") {
        throw new Error("本机生成结果暂时不可用");
    }
    const info = { width: media.width, height: media.height, durationMs: media.durationMs, bytes: media.size, mimeType: media.mimeType };
    const result = item.kind === "image" ? { images: [info] } : { [item.kind]: info };
    return { ...summary, resultJson: JSON.stringify(result) };
}

export function localCreationSourceNodes(tasks: CanvasHistoryTask[], nodes: CanvasNodeData[]) {
    const byRun = new Map<string, CanvasHistoryTask>();
    for (const task of tasks) if (task.localCreation) byRun.set(task.localCreation.runId, task);
    const matches = new Map<string, string>();
    for (const node of nodes) {
        const meta = node.metadata;
        const run = meta?.nativeCreation;
        if (run?.state !== "completed" || run.kind !== node.type || (meta?.resultOrigin && meta.resultOrigin !== "generated")) continue;
        const task = byRun.get(run.id);
        const item = task?.localCreation;
        if (task && item && item.kind === node.type && item.provider === run.provider
            && item.resourceId === resourceIdFromStorageKey(meta?.storageKey) && !matches.has(task.id)) {
            matches.set(task.id, node.id);
        }
    }
    return matches;
}

export function generationHistoryVideoSource(task: GenerationTask) {
    // Saved outputs outlive the provider's signed delivery URL in resultJson.
    const output = task.outputs?.find((item) => item.mediaType === "video" && item.outputIndex === 0);
    if (output?.resourceId) return { storageKey: resourceStorageKey(output.resourceId), url: "" };
    const result = JSON.parse(task.resultJson || "{}");
    const media = result.video;
    const fallback = media?.dataUrl || media?.url || "";
    const id = resourceIdFromStorageKey(media?.storageKey)
        || ownedResourceIdFromMediaRef(media?.storageKey, fallback)
        || (typeof media?.resourceId === "string" ? media.resourceId : "")
        || (typeof result.resourceId === "string" ? result.resourceId : "");
    if (id) return { storageKey: resourceStorageKey(id), url: "" };
    if (!fallback && !media?.storageKey) throw new Error("缺少媒体地址");
    return { storageKey: media?.storageKey || "", url: fallback };
}

export type CanvasGenerationHistorySelectGate = {
    open: boolean;
    projectId: string;
    mounted: boolean;
    selectionEpoch: number;
};

/** List filter for TaskSummary cards. Display uses previewUrl/previewKind; resultJson lives on detail. */
export function insertableCanvasGenerationHistoryTasks(
    tasks: CanvasHistoryTask[],
    options: { projectId: string; keyword?: string },
) {
    const projectId = options.projectId.trim();
    if (!projectId) return [];
    const keyword = (options.keyword || "").trim().toLocaleLowerCase();
    const seen = new Set<string>();
    return tasks
        .filter((task) => task.projectId === projectId)
        .filter((task) => task.status === "succeeded")
        .filter((task) => INSERTABLE_HISTORY_MODES.has(generationTaskMode(task)))
        .filter((task) => !keyword || `${task.prompt} ${task.model || ""}`.toLocaleLowerCase().includes(keyword))
        .filter((task) => {
            const id = task.outputs?.find(output => output.outputIndex === 0)?.resourceId
                || ownedResourceIdFromMediaRef(undefined, task.previewUrl);
            const key = id ? `media:${id}` : `task:${task.id}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        })
        .sort((left, right) => Date.parse(right.completedAt || right.createdAt) - Date.parse(left.completedAt || left.createdAt));
}

/** Close / canvas switch / unmount after await must not apply the old detail. */
export function canvasGenerationHistorySelectStillValid(
    captured: CanvasGenerationHistorySelectGate,
    live: CanvasGenerationHistorySelectGate,
) {
    if (!captured.mounted || !live.mounted) return false;
    if (!captured.open || !live.open) return false;
    if (captured.selectionEpoch !== live.selectionEpoch) return false;
    const capturedProjectId = captured.projectId.trim();
    const liveProjectId = live.projectId.trim();
    if (!capturedProjectId || capturedProjectId !== liveProjectId) return false;
    return true;
}

/** Pure detail check: strict id + non-empty project match, success, and usable media. */
export function assertCanvasGenerationHistoryTaskForInsert(
    detail: GenerationTask,
    options: { projectId: string; expectedId: string },
): GenerationTask {
    const projectId = options.projectId.trim();
    const expectedId = options.expectedId.trim();
    const detailId = detail.id?.trim() ?? "";
    const detailProjectId = detail.projectId?.trim() ?? "";
    if (!expectedId || !detailId || detailId !== expectedId) {
        throw new Error("该任务没有可插入的生成结果");
    }
    if (!projectId || !detailProjectId || detailProjectId !== projectId) {
        throw new Error("生成任务不属于当前画布");
    }
    if (detail.status === "failed" || detail.status === "cancelled") {
        throw new Error(detail.error || (detail.status === "cancelled" ? "任务已取消" : "任务失败"));
    }
    if (detail.status !== "succeeded") {
        throw new Error(detail.error || "该任务没有可插入的生成结果");
    }
    if (!INSERTABLE_HISTORY_MODES.has(generationTaskMode(detail))) {
        throw new Error("该任务没有可插入的生成结果");
    }
    if (!historyDetailHasInsertableMedia(detail)) {
        throw new Error("该任务没有可插入的生成结果");
    }
    return detail;
}

/** Await an already-started detail query, then apply only if the picker is still the same canvas. */
export async function awaitCanvasGenerationHistoryDetailIfValid(input: {
    detail: Promise<GenerationTask>;
    captured: CanvasGenerationHistorySelectGate;
    live: () => CanvasGenerationHistorySelectGate;
    expectedId: string;
}): Promise<GenerationTask | undefined> {
    const detail = await input.detail;
    if (!canvasGenerationHistorySelectStillValid(input.captured, input.live())) return undefined;
    return assertCanvasGenerationHistoryTaskForInsert(detail, {
        projectId: input.captured.projectId,
        expectedId: input.expectedId,
    });
}

function historyDetailHasInsertableMedia(task: GenerationTask) {
    if (task.outputs?.some((output) => output.outputIndex === 0 && output.mediaType === generationTaskMode(task) && output.resourceId)) return true;
    if (!task.resultJson?.trim()) return false;
    try {
        const result = JSON.parse(task.resultJson) as {
            images?: Array<{ dataUrl?: string; url?: string; storageKey?: string }>;
            video?: { dataUrl?: string; url?: string; storageKey?: string };
            audio?: { dataUrl?: string; url?: string; storageKey?: string };
        };
        if (!result || typeof result !== "object") return false;
        const mode = generationTaskMode(task);
        const image = result.images?.[0];
        if (mode === "image") return Boolean(image?.dataUrl || image?.url || image?.storageKey);
        if (mode === "video") return Boolean(result.video?.dataUrl || result.video?.url || result.video?.storageKey);
        if (mode === "audio") return Boolean(result.audio?.dataUrl || result.audio?.url || result.audio?.storageKey);
        return false;
    } catch {
        return false;
    }
}
