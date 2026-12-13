import { useQueries } from "@tanstack/react-query";
import type { ChannelModelEmptyState, ChannelModelOption } from "@/components/channel-model-menu";
import { ModelIcon } from "@/components/model-picker";
import { localCreationStatusOptions } from "@/hooks/use-local-creation-status";
import type { AssistantGenerationPreferences, AssistantMediaPreference } from "@/lib/canvas/assistant-generation-preferences";
import {
    browserCreationCatalogDetail, creationModelBrand, externalProviderLabel, geminiFlowShotExplorer,
    localCreationChannelId, localCreationConnected, localCreationModelLabel, localCreationModels,
    localCreationProviderIcon, localCreationProvidersByKind,
} from "@/lib/creation-channels";
import type { LocalCreationProvider, LocalCreationStatus } from "@/services/api/local-creation";
import { decodeChannelModel, encodeChannelModel, selectableModelsByCapability, useEffectiveConfig } from "@/stores/use-config-store";
import { useCreationPreferencesStore } from "@/stores/use-creation-preferences-store";
import type { CanvasCreationSettings } from "@/types/canvas";
import { CanvasNativeGenerationSettings, settingsForNativeModel } from "./canvas-native-generation-settings";
import "./canvas-native-node-controls.css";

type MediaKind = keyof AssistantGenerationPreferences;
const mediaProviders = [...new Set((["image", "video", "audio"] as const).flatMap(kind => localCreationProvidersByKind[kind]))];
type LocalOption = ChannelModelOption & {
    provider: LocalCreationProvider;
    settings: CanvasCreationSettings;
    allowVoice: boolean;
    needsVoice: boolean;
};

function mediaModels(provider: LocalCreationProvider, kind: MediaKind, status: LocalCreationStatus, current?: string): (string | undefined)[] {
    // The shot explorer needs a specific image node. A conversation preference has no bound source.
    const models = [...new Set(localCreationModels(status, kind).filter(model => model && model !== geminiFlowShotExplorer))];
    if (provider !== "google-flow" && provider !== "gemini-web") return models;
    // A catalog refresh must not invalidate a saved choice to use the active browser model.
    if (current === "@default") return [undefined, ...models];
    if (models.length) return models;
    // Match the node picker for old bridges and for Flow Music before its first catalog sync.
    if ((provider === "google-flow" && kind === "audio") ||
        (!status.catalogReady && (status.automaticTabs || provider === "gemini-web" || !status.flowSettings))) return [undefined];
    return [];
}

export function useAssistantLocalMediaOptions(enabled: boolean, openSettings?: (provider: LocalCreationProvider) => void) {
    const visibility = useCreationPreferencesStore(state => state.preferences.modelChannels);
    const queries = useQueries({ queries: enabled ? mediaProviders.map(provider => localCreationStatusOptions(provider)) : [] });

    return (kind: MediaKind, current?: string) => {
        const options: LocalOption[] = [];
        const emptyChannels: Record<string, ChannelModelEmptyState> = {};
        const selected = current ? decodeChannelModel(current) : null;
        for (const provider of enabled ? localCreationProvidersByKind[kind] : []) {
            const channelId = localCreationChannelId(provider);
            const channelLabel = provider === "google-flow" && kind === "audio" ? "Flow Music" : externalProviderLabel[provider];
            const query = queries[mediaProviders.indexOf(provider)];
            const status = query.data;
            const connected = localCreationConnected(status, provider, kind);
            const isCurrent = selected?.channelId === channelId;
            if (!isCurrent && (visibility?.hiddenChannelIds.includes(channelId) || (!connected && visibility?.hideUnconfigured))) continue;
            const models = connected && status ? mediaModels(provider, kind, status, isCurrent ? selected?.model : undefined) : [];
            const browser = provider === "google-flow" || provider === "gemini-web";
            if (!models.length && openSettings && (isCurrent || browser || visibility?.hideEmpty === false)) {
                emptyChannels[channelId] = {
                    label: channelLabel,
                    detail: query.isError ? "暂时无法读取渠道，请重新检测。" : !query.isFetched ? "正在检测渠道…" :
                        browser && (!connected || !status?.catalogReady) ? browserCreationCatalogDetail(provider, kind, status) :
                        connected ? "此渠道尚未提供可用模型。" : status?.detail || "请先连接渠道。",
                    action: `打开 ${channelLabel} 设置`,
                    onAction: () => openSettings(provider),
                };
            }
            for (const model of models) {
                const tools = (model && status?.audioTools?.[model]) || [];
                const allowVoice = provider === "libtv" && kind === "audio" && (!tools.length || tools.includes("speech"));
                const brand = model && (provider === "lovart" || provider === "libtv") && creationModelBrand(model);
                options.push({
                    provider, channelId, channelLabel, allowVoice,
                    needsVoice: allowVoice && tools.includes("speech") && !tools.includes("music"),
                    value: encodeChannelModel(channelId, model || "@default"),
                    label: model ? localCreationModelLabel(model, status) : "网页当前模型",
                    icon: <ModelIcon icon={brand || localCreationProviderIcon[provider]} />,
                    settings: settingsForNativeModel(provider, kind, model, {}, undefined, allowVoice),
                });
            }
        }
        return { options, emptyChannels, selected: options.find(option => option.value === current) };
    };
}

// New Chat turns can use a connected local channel even when no API model
// exists. Keep this fallback separate from explicit per-session preferences.
export function useChatMediaDefaults(enabled: boolean) {
    const config = useEffectiveConfig();
    const local = useAssistantLocalMediaOptions(enabled);
    const defaults: AssistantGenerationPreferences = {};
    if (enabled) {
        for (const kind of ["image", "video", "audio"] as const) {
            if (selectableModelsByCapability(config, kind).length) continue;
            const choice = local(kind).options.find(option => !option.needsVoice);
            if (choice) defaults[kind] = localMediaPreference(choice);
        }
    }
    return defaults;
}

export function localMediaPreference(option: LocalOption, settings = option.settings): AssistantMediaPreference {
    const { ratio, resolution, voice, durationSeconds, thinking } = settings;
    return { model: option.value, size: ratio, resolution, voice, durationSeconds, thinking };
}

export function AssistantLocalMediaSettings({ kind, option, value, onChange }: {
    kind: MediaKind;
    option: LocalOption;
    value: AssistantMediaPreference;
    onChange: (value: AssistantMediaPreference) => void;
}) {
    if (option.provider === "gemini-web" || (kind === "audio" && !option.allowVoice)) return null;
    const { size, resolution, voice, durationSeconds, thinking } = value;
    return <CanvasNativeGenerationSettings kind={kind} provider={option.provider} allowVoice={option.allowVoice}
        settings={{ ...option.settings, ratio: size, resolution, voice, durationSeconds, thinking }}
        onChange={next => onChange(localMediaPreference(option, next))} />;
}
