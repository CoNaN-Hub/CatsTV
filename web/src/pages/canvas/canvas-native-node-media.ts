import { applyGeneratedMediaResultMetadata } from "@/lib/canvas/canvas-generation-task-sync";
import { buildImageHistoryItemFromMetadata, snapshotNodeImageHistoryBeforeRegenerate, upsertCanvasImageHistory } from "@/lib/canvas/canvas-image-history";
import { mediaConversionSourceFingerprint } from "@/lib/canvas/media-conversion-fingerprint";
import { textCheckpoint } from "@/lib/canvas/text-revisions";
import type { LocalCreationJob } from "@/services/api/local-creation";
import { resourceFileUrl, resourceStorageKey, type RemoteResource } from "@/services/api/resources";
import type { CanvasNativeCreationRun, CanvasNodeData } from "@/types/canvas";

export function matchesNativeJob(run: CanvasNativeCreationRun, job: LocalCreationJob) {
    return run.id === job.id && run.provider === job.provider && run.kind === job.kind;
}

function creationSource(run: CanvasNativeCreationRun) {
    const { model, ratio, resolution, durationSeconds, modelParams, thinking, voice, firstFrame, referenceNodeId, flowProjectUrl } = { ...run.request, ...run };
    const settings = model || ratio || resolution || durationSeconds || thinking || voice || firstFrame || referenceNodeId || flowProjectUrl
        ? { model, ratio, resolution, durationSeconds, modelParams, thinking, voice, firstFrame, referenceNodeId, flowProjectUrl } : undefined;
    return { provider: run.provider, runId: run.id, ...(settings ? { settings } : {}) };
}

export function bindNativeNodeMedia(node: CanvasNodeData, run: CanvasNativeCreationRun, media: RemoteResource, prompt?: string): CanvasNodeData {
    if (media.kind !== run.kind || media.status !== "ready") throw new Error("渠道结果还未准备好，或媒体类型与节点不一致。");
    if (mediaConversionSourceFingerprint(node) !== run.sourceMedia) {
        return { ...node, metadata: { ...node.metadata, nativeCreation: {
            ...run, state: "interrupted", detail: "等待期间节点素材已替换，渠道结果保留在本机素材中。",
        } } };
    }
    const previousHistory = run.kind === "image" ? snapshotNodeImageHistoryBeforeRegenerate(node) : undefined;
    const metadata = applyGeneratedMediaResultMetadata(node, {
        content: resourceFileUrl(media.id),
        storageKey: resourceStorageKey(media.id),
        status: "success",
        naturalWidth: media.width,
        naturalHeight: media.height,
        durationMs: media.durationMs,
        bytes: media.size,
        mimeType: media.mimeType,
    }, {
        taskId: undefined,
        taskStatus: undefined,
        taskOutcome: undefined,
        generationErrorCode: undefined,
        generationErrorSummary: undefined,
        generationPreflightError: undefined,
        videoPreview: undefined,
        previewContent: undefined,
        creationModelSelection: undefined,
        externalCreation: creationSource(run),
        nativeCreation: run,
        ...(prompt ? { prompt, composerContent: node.metadata?.composerContent ?? prompt } : {}),
        ...(previousHistory?.length ? { imageHistory: previousHistory } : {}),
    });
    if (run.kind === "image") {
        const item = buildImageHistoryItemFromMetadata(metadata);
        if (item) metadata.imageHistory = upsertCanvasImageHistory(metadata.imageHistory, item, item);
    }
    return { ...node, metadata };
}

export function bindNativeNodeText(node: CanvasNodeData, run: CanvasNativeCreationRun, text: string, prompt?: string): CanvasNodeData {
    const unchanged = mediaConversionSourceFingerprint(node) === run.sourceMedia;
    return { ...node, metadata: { ...node.metadata, ...(unchanged ? {
        ...textCheckpoint(node, Date.now()), content: text, richText: undefined, status: "success" as const, prompt,
        composerContent: node.metadata?.composerContent ?? prompt,
        creationModelSelection: undefined,
        externalCreation: creationSource(run), nativeCreation: run,
    } : { nativeCreation: { ...run, state: "interrupted" as const, detail: "等待期间节点文字已修改。" } }) } };
}
