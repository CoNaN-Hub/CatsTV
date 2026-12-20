import { descriptorQuery, withReferenceOptions } from "./tool-reference-options";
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

export type BrowserImageIssue = "reload" | "offline" | "catalog";

function browserImageIssue(results: ReturnType<typeof useToolChannelStatus>): BrowserImageIssue | undefined {
    const web = results.filter(item => item.provider === "google-flow" || item.provider === "gemini-web");
    if (web.some(item => item.query.data?.browserUpgradeRequired)) return "reload";
    const flow = web.find(item => item.provider === "google-flow")?.query.data;
    if (flow?.connected && !flow.flowImageEdit && !flow.toolReferences?.some(r => r.kind === "image")) return "reload";
    if (web.some(item => item.query.data?.browserOffline) && !web.some(item => item.query.data?.connected)) return "offline";
    if (web.some(({query: {data}}) => data?.connected && !data.imageModels?.length &&
        (data.geminiImageEdit || data.flowImageEdit) && !data.toolReferences?.some(r => r.kind === "image"))) return "catalog";
}

export function useToolModels(mode: AtelierMode, imageCount: number, enabled = true) {
    const sources = !enabled ? [] : imageCount === 0 ? localCreationProvidersByKind[mode] :
        localCreationProvidersByKind[mode].filter(provider => provider === "codex" || provider === "dreamina" || provider === "pippit" ||
            ((provider === "gemini-web" || provider === "google-flow") && mode === "image" && imageCount === 1));
    const results = useToolChannelStatus(enabled, sources);
    const candidates = results.flatMap(({ provider, query }) => channelOptions(provider, mode, query.data, imageCount > 0))
        .filter(item => item.maxImages >= imageCount).sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
    const kind = mode === "video" ? "video" : "image";
    const probes = useQueries({ queries: enabled && imageCount > 0 ? candidates
        .filter(item => item.inspect).map(item => descriptorQuery(item, kind)) : [] });
    let cursor = 0;
    const models = candidates.flatMap(item => {
        if (!imageCount || !item.inspect) return [item];
        const checked = withReferenceOptions(item, probes[cursor++]?.data, kind);
        return checked ? [checked] : [];
    });
    return {
        loading: enabled && (results.some(({ query }) => query.isLoading) || probes.some(probe => probe.isLoading)),
        browserIssue: mode === "image" && imageCount === 1 ? browserImageIssue(results) : undefined,
        issue: results.some(({ query }) => query.isError) || probes.some(probe => probe.isError),
        refresh: () => { for (const entry of [...results.map(result => result.query), ...probes]) void entry.refetch(); },
        models: enabled ? models.filter(model => model.maxImages >= imageCount) : [],
    };
}

export function useToolChannelSignature() {
    const results = useToolChannelStatus();
    return JSON.stringify(results.map(({ provider, query: { data } }) => data?.connected &&
        [provider, data.models, data.imageModels, data.imageEditModels, data.videoModels, data.modelNames, data.geminiImageEdit, data.toolReferences]));
}

export type ToolChannelModel = AtelierModel & { provider: LocalCreationProvider; rawModel: string; maxImages: number; canvasReference?: boolean; inspect?: boolean };

export function channelOptions(provider: LocalCreationProvider, mode: AtelierMode, status?: LocalCreationStatus, includeEditOnly = true): ToolChannelModel[] {
    if (!status || !localCreationProvidersByKind[mode].includes(provider) || !localCreationConnected(status, provider, mode)) return [];
    const names = new Set(localCreationModels(status, mode));
    const references = status.toolReferences?.filter(item => item.kind === mode);
    if (includeEditOnly) references?.forEach(item => names.add(item.model));
    names.delete(geminiFlowShotExplorer);
    return Array.from(names, rawModel => {
        const ref = references?.find(item => item.model === rawModel);
        const maxImages = ref?.maxImages ?? (mode === "text" && provider === "codex" ? 10 : 0);
        return {
            id: `tool-local:${provider}:${mode}:${rawModel}`, provider, rawModel, maxImages,
            label: rawModel === "image_gen" && provider === "codex" ? localCreationModelLabel(rawModel, status) :
                `${externalProviderLabel[provider]} · ${localCreationModelLabel(rawModel, status)}`,
            canvasReference: status.referenceImageModels?.includes(rawModel) === true,
            supportsImageLayers: ref?.layers === true,
            priority: ref?.priority,
            previewOnly: ref?.previewOnly,
            supportsFirstFrame: mode === "video" && maxImages === 1,
            inspect: ref?.inspect,
            preferred: false, ratios: ref?.ratios ?? [], resolutions: [], durations: [], supportsImageReference: maxImages > 0,
        };
    });
}

export function toolChannelModels(mode: AtelierMode) {
    const hidden = useCreationPreferencesStore.getState().preferences.modelChannels?.hiddenChannelIds;
    return localCreationProvidersByKind[mode].filter(provider => visible(provider, hidden))
        .flatMap(provider => channelOptions(provider, mode, appQueryClient.getQueryData<LocalCreationStatus>(localCreationStatusKey(provider))));
}
