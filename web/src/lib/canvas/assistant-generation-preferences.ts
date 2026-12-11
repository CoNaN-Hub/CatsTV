import { scopedLocalStorage } from "@/lib/user-scope";

export type AssistantMediaPreference = { model: string; size?: string; resolution?: string };
export type AssistantGenerationPreferences = Partial<Record<"image" | "video", AssistantMediaPreference>>;

function preferenceKey(canvasId: string, sessionId: string | null) {
    return `canvas:assistant-generation:${JSON.stringify([canvasId, sessionId])}`;
}

export function readAssistantGenerationPreferences(canvasId: string, sessionId: string | null): AssistantGenerationPreferences {
    try {
        const value = JSON.parse(scopedLocalStorage.getItem(preferenceKey(canvasId, sessionId)) || "{}");
        return Object.fromEntries((["image", "video"] as const).flatMap(kind => {
            const item = value?.[kind];
            if (typeof item?.model !== "string" || !item.model.trim()) return [];
            return [[kind, { model: item.model, size: typeof item.size === "string" ? item.size : undefined,
                resolution: typeof item.resolution === "string" ? item.resolution : undefined }]];
        }));
    } catch {
        return {};
    }
}

export function saveAssistantGenerationPreferences(canvasId: string, sessionId: string | null, prefs: AssistantGenerationPreferences) {
    scopedLocalStorage.setItem(preferenceKey(canvasId, sessionId), JSON.stringify(prefs));
}

export function removeAssistantGenerationPreferences(canvasId: string, sessionId: string | null) {
    scopedLocalStorage.removeItem(preferenceKey(canvasId, sessionId));
}
