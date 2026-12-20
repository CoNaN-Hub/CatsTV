import { scopedLocalStorage } from "@/lib/user-scope";
import type { LocalCreationKind, LocalCreationStatus } from "@/services/api/local-creation";

const key = "lovart-model-names-v1";
const previewLifetime = 24 * 60 * 60 * 1000;

// This small index is only for rendering the two pickers. Never persist a
// connection, permissions, provider diagnostics or usable generation settings.
export function rememberLovartCatalog(status: LocalCreationStatus) {
    if (!status.connected || !status.catalogReady) return;
    const { imageModels = [], videoModels = [] } = status;
    const modelNames = Object.fromEntries([...imageModels, ...videoModels].map(id => [id, status.modelNames?.[id] || id]));
    scopedLocalStorage.setItem(key, JSON.stringify({ saved: Date.now(), imageModels, videoModels, modelNames }));
}

export function lovartCatalogPreview(query: { data?: LocalCreationStatus; isFetching: boolean }, kind: LocalCreationKind): LocalCreationStatus | undefined {
    if (kind !== "image" && kind !== "video") return;
    const status = query.data;
    if (status?.connected && (status.catalogReady || (kind === "image" ? status.imageModels : status.videoModels)?.length)) return;
    const raw = scopedLocalStorage.getItem(key);
    if (!raw) return;
    try {
        const { saved, imageModels, videoModels, modelNames } = JSON.parse(raw);
        const ids = kind === "image" ? imageModels : videoModels;
        if (!Number.isFinite(saved) || Date.now() - saved > previewLifetime ||
            !Array.isArray(ids) || !ids.length || !ids.every(id => typeof id === "string" && typeof modelNames?.[id] === "string")) return;
        const detail = query.isFetching ? "正在核对 Lovart，先显示上次读取的模型。" :
            (status?.detail || "暂时无法读取 Lovart。") + " 以下为上次读取的模型，暂不可选。";
        return { available: false, connected: false, detail, modelNames,
            ...(kind === "image" ? { imageModels: ids } : { videoModels: ids }) };
    } catch {
        // Corrupt preview data must never block the real lookup.
        return;
    }
}
