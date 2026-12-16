import { isTrustedLocalOriginUrl } from "@/lib/desktop-shell";
import { apiBaseURL, http } from "@/services/api/request";
import { usesBrowserLocalResourceStore } from "@/services/workspace-resource-storage";

let verifiedProxy = false;

// The Vite preview shares its canvas with the Go workspace via /api. Unlike a
// standalone local browser, it must also share the resources used by that canvas.
export async function usePrevisIndexedDB(signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (!usesBrowserLocalResourceStore()) return false;
    if (typeof window === "undefined" || !isTrustedLocalOriginUrl(window.location.origin) || apiBaseURL !== "/api") return true;
    const target = import.meta.env.VITE_API_PROXY_TARGET?.trim();
    if (target) return !isTrustedLocalOriginUrl(target);
    if (!verifiedProxy) {
        try {
            const live = await http.get<{ status: string; build?: { goVersion?: string } }>("/health/live", { signal, timeout: 1500 });
            verifiedProxy = live?.status === "ok" && !!live.build?.goVersion;
        } catch {
            signal?.throwIfAborted();
        }
    }
    return !verifiedProxy;
}

export async function imageInfo(blob: Blob) {
    const bitmap = await createImageBitmap(blob);
    try {
        return { width: bitmap.width, height: bitmap.height };
    } finally {
        bitmap.close();
    }
}
