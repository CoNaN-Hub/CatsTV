import { mediaSlots, legacyAudioSlot, type MediaSlot } from "./media-slots";
import { scopedLocalStorage } from "@/lib/user-scope";

export type AssistantMediaPreference = { model: string; modelParams?: Record<string, string>; size?: string; resolution?: string; durationSeconds?: number; thinking?: string; voice?: string };
export type AssistantGenerationPreferences = Partial<Record<MediaSlot | "audio", AssistantMediaPreference>>;

function preferenceKey(canvasId: string, sessionId: string | null) {
    return `canvas:assistant-generation:${JSON.stringify([canvasId, sessionId])}`;
}

export function readAssistantGenerationPreferences(canvasId: string, sessionId: string | null): AssistantGenerationPreferences {
    try {
        const value = JSON.parse(scopedLocalStorage.getItem(preferenceKey(canvasId, sessionId)) || "{}");
        if (typeof value?.audio?.model === "string") value[legacyAudioSlot(value.audio.model)] ??= value.audio;
        return Object.fromEntries(mediaSlots.flatMap(kind => {
            const item = value?.[kind];
            if (typeof item?.model !== "string" || !item.model.trim()) return [];
            return [[kind, { model: item.model, modelParams: item.model.startsWith("local-lovart::") ? item.modelParams : undefined, size: typeof item.size === "string" ? item.size : undefined,
                resolution: typeof item.resolution === "string" ? item.resolution : undefined,
                durationSeconds: Number.isInteger(item.durationSeconds) ? item.durationSeconds : undefined,
                thinking: typeof item.thinking === "string" ? item.thinking : undefined,
                voice: typeof item.voice === "string" ? item.voice : undefined }]];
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
