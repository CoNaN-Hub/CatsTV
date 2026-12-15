import { useQueries } from "@tanstack/react-query";
import { localCreationStatusKey, localCreationStatusOptions } from "@/hooks/use-local-creation-status";
import { appQueryClient } from "@/lib/query-client";
import {
    externalProviderLabel, geminiFlowShotExplorer, localCreationChannelId, localCreationConnected,
    localCreationModelLabel, localCreationModels, localCreationProvidersByKind,
} from "@/lib/creation-channels";
import type { LocalCreationProvider, LocalCreationStatus } from "@/services/api/local-creation";
import { workspaceCapabilities } from "@/services/workspace-mode";
import { useCreationPreferencesStore } from "@/stores/use-creation-preferences-store";
import type { AtelierMode, AtelierModel } from "./bridge";

const providers = [...new Set(Object.values(localCreationProvidersByKind).flat())];

function visible(provider: LocalCreationProvider, hidden?: readonly string[]) {
    const capabilities = workspaceCapabilities();
    return capabilities.local && capabilities.providerCalls && !hidden?.includes(localCreationChannelId(provider));
}

// Subscribe once per mounted tool. The iframe relay reads the same cache on each catalog request.
export function useToolChannelStatus(enabled = true, sources: readonly LocalCreationProvider[] = providers) {
    const hidden = useCreationPreferencesStore(state => state.preferences.modelChannels?.hiddenChannelIds);
    const queries = useQueries({ queries: sources.map(provider =>
        localCreationStatusOptions(provider, enabled && visible(provider, hidden))) });
    return sources.flatMap((provider, i) => visible(provider, hidden) ? [{ provider, query: queries[i] }] : []);
}

export function useToolModels(mode: AtelierMode, imageCount: number, enabled = true) {
    const sources = imageCount === 0 ? localCreationProvidersByKind[mode] :
        localCreationProvidersByKind[mode].filter(provider => provider === "codex" || provider === "dreamina" ||
            (provider === "gemini-web" && mode === "image" && imageCount === 1));
    const results = useToolChannelStatus(enabled, sources);
    const models = results.flatMap(({ provider, query }) => channelOptions(provider, mode, query.data, imageCount > 0));
    return {
        loading: enabled && results.some(({ query }) => query.isLoading),
        models: enabled ? models.filter(model => model.maxImages >= imageCount) : [],
    };
}

export function useToolChannelSignature() {
    const results = useToolChannelStatus();
    return JSON.stringify(results.map(({ provider, query: { data } }) => data?.connected &&
        [provider, data.models, data.imageModels, data.imageEditModels, data.videoModels, data.modelNames, data.geminiImageEdit]));
}

export type ToolChannelModel = AtelierModel & { provider: LocalCreationProvider; rawModel: string; maxImages: number };

export function channelOptions(provider: LocalCreationProvider, mode: AtelierMode, status?: LocalCreationStatus, includeEditOnly = true): ToolChannelModel[] {
    if (!status || !localCreationProvidersByKind[mode].includes(provider) || !localCreationConnected(status, provider, mode)) return [];
    const names = new Set(localCreationModels(status, mode));
    if (includeEditOnly && mode === "image" && provider === "dreamina") status.imageEditModels?.forEach(name => names.add(name));
    names.delete(geminiFlowShotExplorer);
    return Array.from(names, rawModel => {
        let maxImages = 0;
        if (provider === "codex" && (mode === "text" || rawModel === "image_gen")) maxImages = 10;
        if (mode === "image" && provider === "dreamina" && status.imageEditModels?.includes(rawModel)) maxImages = 10;
        if (mode === "image" && provider === "gemini-web" && status.geminiImageEdit && rawModel === "Nano Banana 3") maxImages = 1;
        return {
            id: `tool-local:${provider}:${mode}:${rawModel}`, provider, rawModel, maxImages,
            label: rawModel === "image_gen" && provider === "codex" ? localCreationModelLabel(rawModel, status) :
                `${externalProviderLabel[provider]} · ${localCreationModelLabel(rawModel, status)}`,
            supportsImageLayers: provider === "gemini-web" && maxImages === 1,
            preferred: false, ratios: [], resolutions: [], durations: [], supportsImageReference: maxImages > 0,
        };
    });
}

export function toolChannelModels(mode: AtelierMode) {
    const hidden = useCreationPreferencesStore.getState().preferences.modelChannels?.hiddenChannelIds;
    return localCreationProvidersByKind[mode].filter(provider => visible(provider, hidden))
        .flatMap(provider => channelOptions(provider, mode, appQueryClient.getQueryData<LocalCreationStatus>(localCreationStatusKey(provider))));
}
