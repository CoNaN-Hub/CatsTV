import { createClientId } from "@/lib/client-id";
import { confinedArchivePath, createZip } from "@/lib/zip";
import { getResourceBlob, resourceStorageKey, uploadResourceFile } from "@/services/api/resources";
import {
    downloadOwnedOrBrowserMedia,
    isWailsNativeShell,
    MAX_OWNED_ARTIFACT_BYTES,
    saveOwnedNativeArchiveFiles,
    saveOwnedOrBrowserBlob,
    type OwnedMediaSaveResult,
} from "@/services/desktop-media-save";

export type GameToolFile = { name: string } & ({ blob: Blob } | { resourceId: string });

type SaveOptions = { signal?: AbortSignal; onSaving?: () => void };

const stagedUploadKeys = new WeakMap<Blob, string>();

async function stageFile(fileName: string, blob: Blob, signal?: AbortSignal): Promise<string> {
    let idempotencyKey = stagedUploadKeys.get(blob);
    if (!idempotencyKey) {
        idempotencyKey = `game-tool-export:${createClientId()}`;
        stagedUploadKeys.set(blob, idempotencyKey);
    }
    const resource = await uploadResourceFile(blob, "file", { fileName, idempotencyKey }, undefined, signal);
    return resource.id;
}

export async function exportGameToolFile(file: GameToolFile, options: SaveOptions = {}): Promise<OwnedMediaSaveResult> {
    options.signal?.throwIfAborted();
    if ("resourceId" in file) {
        options.onSaving?.();
        return downloadOwnedOrBrowserMedia({ fileName: file.name, resourceId: file.resourceId });
    }
    if (!file.blob.size) throw new Error("没有可导出的文件");
    if (isWailsNativeShell() && file.blob.size > MAX_OWNED_ARTIFACT_BYTES) {
        const resourceId = await stageFile(file.name, file.blob, options.signal);
        options.signal?.throwIfAborted();
        options.onSaving?.();
        return downloadOwnedOrBrowserMedia({ fileName: file.name, resourceId });
    }
    options.onSaving?.();
    return saveOwnedOrBrowserBlob(file.name, file.blob);
}

export async function exportGameToolArchive(
    fileName: string,
    files: readonly GameToolFile[],
    options: SaveOptions = {},
): Promise<OwnedMediaSaveResult> {
    options.signal?.throwIfAborted();
    if (!files.length) throw new Error("没有可导出的文件");
    const names = new Set<string>();
    const entries = files.map((file) => {
        const name = confinedArchivePath(file.name);
        if (names.has(name)) throw new Error(`导出包存在重名文件：${name}`);
        names.add(name);
        return { ...file, name };
    });

    if (typeof window !== "undefined" && window.go?.main?.DesktopApp?.SaveOwnedArchive) {
        let inlineBytes = 0;
        const nativeFiles: { name: string; data: BlobPart; resourceId?: string }[] = [];
        for (const entry of entries) {
            options.signal?.throwIfAborted();
            if ("resourceId" in entry) {
                nativeFiles.push({ name: entry.name, data: "", resourceId: entry.resourceId });
            } else if (inlineBytes + entry.blob.size <= MAX_OWNED_ARTIFACT_BYTES) {
                nativeFiles.push({ name: entry.name, data: entry.blob });
                inlineBytes += entry.blob.size;
            } else {
                const leaf = entry.name.slice(entry.name.lastIndexOf("/") + 1);
                const resourceId = await stageFile(leaf, entry.blob, options.signal);
                nativeFiles.push({ name: entry.name, data: "", resourceId });
            }
        }
        const status = await saveOwnedNativeArchiveFiles(fileName, nativeFiles, options);
        if (status) return status;
    }

    const browserFiles: { name: string; data: Blob }[] = [];
    for (const entry of entries) {
        options.signal?.throwIfAborted();
        const data = "blob" in entry ? entry.blob : await getResourceBlob(resourceStorageKey(entry.resourceId), { signal: options.signal });
        if (!data) throw new Error(`无法读取可导出的文件：${entry.name}`);
        browserFiles.push({ name: entry.name, data });
    }
    options.signal?.throwIfAborted();
    const archive = await createZip(browserFiles);
    return exportGameToolFile({ name: fileName, blob: archive }, options);
}
