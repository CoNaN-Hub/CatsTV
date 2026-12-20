import { mediaSlots, legacyAudioSlot, type MediaSlot } from "./media-slots";
import { scopedLocalStorage } from "@/lib/user-scope";
import type { NativeModelOptions } from "@/services/api/local-creation";
import { resolveNativeSettings } from "./native-model-settings";

export type AssistantMediaPreference = { model: string; modelParams?: Record<string, string>; size?: string; resolution?: string; durationSeconds?: number; thinking?: string; voice?: string };
export type AssistantGenerationPreferences = Partial<Record<MediaSlot | "audio", AssistantMediaPreference>>;

function preferenceKey(canvasId: string, sessionId: string | null) {
    return `canvas:assistant-generation:${JSON.stringify([canvasId, sessionId])}`;
}

// Snapshot the options shown for this model. A control left at its displayed
// default is otherwise absent from the assistant's request.
export function withMediaDefaults(prefs: AssistantGenerationPreferences, slot: MediaSlot, options?: NativeModelOptions): AssistantGenerationPreferences {
    const choice = prefs[slot];
    // Audio uses the provider's own parameters. Generic dimensions and video
    // duration are not valid for speech, music or effects.
    if (!choice?.model.startsWith("local-") || !options || (slot !== "image" && slot !== "video")) return prefs;
    const { settings, current, fields, error, adjustment } = resolveNativeSettings({
        ratio: choice.size, resolution: choice.resolution, durationSeconds: choice.durationSeconds, modelParams: choice.modelParams,
    }, options);
    if (error || adjustment) return prefs;
    const next = { ...choice };
    if (!choice.size && settings.ratio) next.size = settings.ratio;
    if (!choice.resolution && settings.resolution) next.resolution = settings.resolution;
    if (slot === "video" && choice.durationSeconds === undefined && settings.durationSeconds && settings.durationSeconds > 0) {
        next.durationSeconds = settings.durationSeconds;
    }
    if (choice.model.startsWith("local-pippit::") && current.effort && fields.some(f => f.key === "effort" && f.values?.includes(current.effort))) {
        next.modelParams = { ...choice.modelParams, effort: current.effort };
    }
    return { ...prefs, [slot]: next };
}

export function readAssistantGenerationPreferences(canvasId: string, sessionId: string | null): AssistantGenerationPreferences {
    try {
        const value = JSON.parse(scopedLocalStorage.getItem(preferenceKey(canvasId, sessionId)) || "{}");
        if (typeof value?.audio?.model === "string") value[legacyAudioSlot(value.audio.model)] ??= value.audio;
        return Object.fromEntries(mediaSlots.flatMap(kind => {
            const item = value?.[kind];
            if (typeof item?.model !== "string" || !item.model.trim()) return [];
            return [[kind, { model: item.model, modelParams: /^local-(lovart|libtv|pippit)::/.test(item.model) ? item.modelParams : undefined, size: typeof item.size === "string" ? item.size : undefined,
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
