import { useQuery } from "@tanstack/react-query";
import { rememberLovartCatalog } from "@/lib/lovart-catalog";
import { getLocalCreationStatus, type LocalCreationStatus, type LocalCreationStatusProvider } from "@/services/api/local-creation";
import { ApiError } from "@/services/api/request";

export const localCreationStatusKey = (provider: LocalCreationStatusProvider) => ["local-creation-status", provider] as const;

async function readLovartStatus() {
    const status = await getLocalCreationStatus("lovart");
    rememberLovartCatalog(status);
    return status;
}

function missingCatalog(provider: LocalCreationStatusProvider, data: LocalCreationStatus) {
    if (provider === "codex" || provider === "antigravity") return !data.models?.length;
    if (provider === "lovart" || provider === "dreamina" || provider === "pippit") return !data.catalogReady;
    return !data.imageModels?.length && !data.videoModels?.length && !data.audioModels?.length;
}

export function localCatalogIssue(provider: LocalCreationStatusProvider, query: {
    data?: LocalCreationStatus; isError: boolean; isFetching: boolean;
}) {
    if (query.isFetching) return provider === "lovart" ? "正在读取 Lovart 模型…" : "正在读取渠道模型…";
    if (query.isError) return "暂时无法读取渠道模型，请重新检测。";
    const status = query.data;
    if (status?.connected && missingCatalog(provider, status)) return status.detail || "已连接，正在等待模型目录。";
    if (provider === "pippit" && !status?.connected) return status?.detail || "请先连接小云雀 CLI。";
    if (provider === "lovart" && !status?.connected) return status?.detail || "请先连接 Lovart。";
}

// Only visible pickers and settings need live discovery. An idle canvas can
// have many observers of the same CLI, each capable of starting a process.
export function localCreationStatusOptions(provider: LocalCreationStatusProvider, enabled = true, watchCatalog = false) {
    const browser = provider === "google-flow" || provider === "gemini-web";
    const media = !browser;
    return {
        queryKey: localCreationStatusKey(provider),
        // Accessing TanStack's signal opts into cancellation on last unmount.
        // Let the bounded Lovart discovery finish across picker / route changes.
        queryFn: provider === "lovart" ? readLovartStatus :
            ({ signal }: { signal: AbortSignal }) => getLocalCreationStatus(provider, signal),
        staleTime: provider === "lovart" ? ({ state }: { state: { data?: LocalCreationStatus } }) =>
            state.data?.connected && state.data.catalogReady ? 30_000 : 2000 : browser || watchCatalog ? 3000 : 60_000,
        refetchInterval: ({ state }: { state: { data?: LocalCreationStatus; error: unknown } }) => {
            if (browser || (state.error instanceof ApiError && (state.error.status === undefined || state.error.status >= 500))) return 5000;
            if (!watchCatalog || !state.data) return false;
            if (!state.data.connected) return state.data.available || provider === "lovart" ? 10_000 : false;
            return missingCatalog(provider, state.data) ? 5000 : 30_000;
        },
        retry: (count: number, error: unknown) => media && count === 0 && error instanceof ApiError &&
            (error.status === undefined || error.status >= 500),
        refetchOnWindowFocus: media,
        refetchOnReconnect: true,
        enabled,
    };
}

export function useLocalCreationStatus(provider: LocalCreationStatusProvider, enabled = true, watchCatalog = false) {
    return useQuery(localCreationStatusOptions(provider, enabled, watchCatalog));
}
