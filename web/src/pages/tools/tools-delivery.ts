import { canvasAssetHandoffSearchParams } from "@/lib/canvas/canvas-asset-handoff";
import { getResource, ownedResourceIdFromMediaRef, resourceFileUrl, resourceStorageKey } from "@/services/api/resources";
import { uploadMediaFile } from "@/services/file-storage";
import { uploadImage } from "@/services/image-storage";
import { loadAssetsForUse } from "@/services/local-workspace-sync";
import { WorkspaceAssetUnavailableError } from "@/services/workspace-asset-read";
import { persistWorkspaceAssetLink, WorkspaceAssetMediaPendingError } from "@/services/workspace-asset-repository";
import { isCanonicalWorkspaceMediaPersistSource } from "@/services/workspace-resource-storage";
import { useAssetStore, type Asset, type NewAsset } from "@/stores/use-asset-store";
import type { AiToolResult } from "./tools-ai-contract";

type ResultSave = { assetId?: string; pending?: Promise<string> };

function assertMediaSaved(uploaded: { storageKey: string; pendingRemoteUpload?: boolean; remoteUploadError?: string }) {
    if (isCanonicalWorkspaceMediaPersistSource(uploaded)) return;
    if (uploaded.remoteUploadError) throw new Error(uploaded.remoteUploadError);
    throw new WorkspaceAssetMediaPendingError();
}

async function prepareToolAsset({ file, kind, resourceId, taskId }: AiToolResult): Promise<NewAsset> {
    const common = {
        title: file.name.replace(/\.[^.]+$/, "") || file.name,
        tags: [],
        category: "material" as const,
        status: "confirmed" as const,
        source: "工具箱",
        metadata: { source: "tool-result", savedToLibrary: true, ...(taskId ? { taskId } : {}) },
    };
    if (kind === "text") return {
        ...common,
        kind,
        coverUrl: "",
        data: { content: await file.text() },
        metadata: { ...common.metadata, format: file.name.split(".").pop()?.toLowerCase() || "txt", fileName: file.name },
    };
    if (resourceId) {
        const resource = await getResource(resourceId);
        if (resource.status !== "ready" || resource.kind !== kind) throw new Error("生成结果文件尚不可用");
        const url = resourceFileUrl(resource.id);
        const data = {
            storageKey: resourceStorageKey(resource.id),
            bytes: resource.size,
            mimeType: resource.mimeType || file.type,
        };
        const dimensions = { width: resource.width ?? 0, height: resource.height ?? 0 };
        if (kind === "image") return { ...common, kind, coverUrl: url, data: { ...data, ...dimensions, dataUrl: url } };
        const media = { ...data, url, durationMs: resource.durationMs };
        if (kind === "video") return { ...common, kind, coverUrl: "", data: { ...media, ...dimensions } };
        return { ...common, kind, coverUrl: "", data: media };
    }
    if (kind === "image") {
        const uploaded = await uploadImage(file);
        assertMediaSaved(uploaded);
        const { url, storageKey, width, height, bytes, mimeType } = uploaded;
        return { ...common, kind, coverUrl: url, data: { dataUrl: url, storageKey, width, height, bytes, mimeType } };
    }

    const uploaded = await uploadMediaFile(file, kind);
    assertMediaSaved(uploaded);
    const { url, storageKey, durationMs, bytes, mimeType } = uploaded;
    const data = { url, storageKey, durationMs, bytes, mimeType };
    if (kind === "audio") return { ...common, kind, coverUrl: "", data };

    return {
        ...common,
        kind,
        coverUrl: uploaded.preview?.pendingRemoteUpload ? "" : uploaded.preview?.url || "",
        data: { ...data, width: uploaded.width ?? 0, height: uploaded.height ?? 0, hasAudio: uploaded.hasAudio },
    };
}

function matchesOutput(asset: Asset, { kind, resourceId }: AiToolResult) {
    if (!resourceId || asset.kind !== kind) return false;
    if (asset.kind === "image") return ownedResourceIdFromMediaRef(asset.data.storageKey, asset.data.dataUrl) === resourceId;
    if (asset.kind === "video" || asset.kind === "audio") return ownedResourceIdFromMediaRef(asset.data.storageKey, asset.data.url) === resourceId;
    return false;
}

async function persistToolResult(result: AiToolResult, save: ResultSave) {
    // Once the media upload succeeds, a failed asset write can retry that same draft.
    if (!save.assetId) {
        if (result.assetId) {
            await loadAssetsForUse([result.assetId]).catch((error: unknown) => {
                if (!(error instanceof WorkspaceAssetUnavailableError)) throw error;
            });
            const existing = useAssetStore.getState().assets.find((item) => item.id === result.assetId && matchesOutput(item, result));
            if (existing) return existing.id;
        }
        const draft = await prepareToolAsset(result);
        const { addAsset, addGenerationAsset } = useAssetStore.getState();
        const effect = result.resourceId ? `tool-output:${result.resourceId}` : result.kind === "text" && result.taskId ? `tool-output:${result.taskId}:srt` : undefined;
        save.assetId = effect ? await addGenerationAsset(effect, draft) : addAsset(draft);
    }
    const asset = useAssetStore.getState().assets.find((item) => item.id === save.assetId);
    if (!asset) throw new Error("找不到待保存的工具结果素材");
    await persistWorkspaceAssetLink({ asset });
    return asset.id;
}

export function createToolResultSaver() {
    const saves = new WeakMap<File, ResultSave>();
    return {
        save(result: AiToolResult): Promise<string> {
            let save = saves.get(result.file);
            if (!save) {
                save = {};
                saves.set(result.file, save);
            }
            const current = save;
            current.pending ??= persistToolResult(result, current).catch((error) => {
                current.pending = undefined;
                throw error;
            });
            return current.pending;
        },
    };
}

export function toolCanvasResultPath(canvasId: string, assetIds: readonly string[]): string {
    return `/canvas/${encodeURIComponent(canvasId)}?${canvasAssetHandoffSearchParams(assetIds).toString()}`;
}
