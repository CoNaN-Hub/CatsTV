import { mediaKind, mediaSlots, legacyAudioSlot, supportsAudioSlot, type MediaSlot } from "@/lib/canvas/media-slots";
import { useQueries } from "@tanstack/react-query";
import type { ChannelModelEmptyState, ChannelModelOption } from "@/components/channel-model-menu";
import { ModelIcon } from "@/components/model-picker";
import { localCreationStatusOptions } from "@/hooks/use-local-creation-status";
import type { AssistantGenerationPreferences, AssistantMediaPreference } from "@/lib/canvas/assistant-generation-preferences";
import {
    browserCreationCatalogDetail, creationModelBrand, externalProviderLabel, conversationMediaModels,
    localCreationChannelId, localCreationConnected, localCreationModelLabel,
    localCreationProviderIcon, localCreationProvidersByKind,
} from "@/lib/creation-channels";
import type { LocalCreationProvider } from "@/services/api/local-creation";
import { decodeChannelModel, encodeChannelModel, selectableModelsByCapability, useEffectiveConfig } from "@/stores/use-config-store";
import { useCreationPreferencesStore } from "@/stores/use-creation-preferences-store";
import type { CanvasCreationSettings } from "@/types/canvas";
import { CanvasNativeGenerationSettings, settingsForNativeModel } from "./canvas-native-generation-settings";
import "./canvas-native-node-controls.css";

type MediaKind = ReturnType<typeof mediaKind>;
const mediaProviders = [...new Set((["image", "video", "audio"] as const).flatMap(kind => localCreationProvidersByKind[kind]))];
type LocalOption = ChannelModelOption & {
    provider: LocalCreationProvider;
    settings: CanvasCreationSettings;
    allowVoice: boolean;
    needsVoice: boolean;
};

export function useAssistantLocalMediaOptions(enabled: boolean, openSettings?: (provider: LocalCreationProvider) => void) {
    const visibility = useCreationPreferencesStore(state => state.preferences.modelChannels);
    const queries = useQueries({ queries: enabled ? mediaProviders.map(provider => localCreationStatusOptions(provider)) : [] });

    return (slot: MediaSlot, current?: string) => {
        const kind = mediaKind(slot);
        const options: LocalOption[] = [];
        const emptyChannels: Record<string, ChannelModelEmptyState> = {};
        const selected = current ? decodeChannelModel(current) : null;
        // Keep discovery-only channels out of automatic routing and node generation.
        const providers = kind === "audio" && openSettings
            ? localCreationProvidersByKind.audio.concat("lovart", "dreamina")
            : localCreationProvidersByKind[kind];
        for (const provider of enabled ? providers : []) {
            if (kind === "audio" && slot !== "music" && provider === "google-flow") continue;
            const channelId = localCreationChannelId(provider);
            const channelLabel = provider === "google-flow" && kind === "audio" ? "Flow Music" : externalProviderLabel[provider];
            const query = queries[mediaProviders.indexOf(provider)];
            const status = query.data;
            const catalogOnly = kind === "audio" && (provider === "lovart" || provider === "dreamina");
            const connected = !catalogOnly && localCreationConnected(status, provider, kind);
            const restriction = provider === "dreamina" ? "当前即梦 CLI 未提供独立音频生成命令" : "当前 Lovart 插件未接入独立音频生成";
            const isCurrent = selected?.channelId === channelId;
            if (!isCurrent && (visibility?.hiddenChannelIds.includes(channelId) || (!(catalogOnly ? status?.connected : connected) && visibility?.hideUnconfigured))) continue;
            const models = (catalogOnly || connected || (openSettings && (provider === "libtv" || provider === "dreamina"))) && status ? conversationMediaModels(provider, kind, status, isCurrent ? selected?.model : undefined) : [];
            const browser = provider === "google-flow" || provider === "gemini-web";
            const matching = models.filter(model => kind !== "audio" || supportsAudioSlot(slot, provider, model ?? "", model ? status?.audioTools?.[model] : undefined));
            if (!matching.length && openSettings && (catalogOnly || isCurrent || browser || visibility?.hideEmpty === false)) {
                emptyChannels[channelId] = {
                    label: channelLabel,
                    detail: query.isError ? "暂时无法读取渠道，请重新检测。" : !query.isFetched ? "正在检测渠道…" :
                        catalogOnly ? restriction + "。" :
                        browser && (!connected || !status?.catalogReady) ? browserCreationCatalogDetail(provider, kind, status) :
                        connected ? "此渠道尚未提供可用模型。" : status?.detail || "请先连接渠道。",
                    action: `打开 ${channelLabel} 设置`,
                    onAction: () => openSettings(provider),
                };
            }
            for (const model of matching) {
                const tools = (model && status?.audioTools?.[model]) || [];
                const allowVoice = provider === "libtv" && slot === "speech" && (!tools.length || tools.includes("speech"));
                const brand = model && (provider === "lovart" || provider === "libtv") && creationModelBrand(model);
                options.push({
                    provider, channelId, channelLabel, allowVoice, disabledReason: catalogOnly ? restriction : connected ? undefined : "请先连接官方账号",
                    needsVoice: allowVoice && tools.includes("speech") && !tools.includes("music"),
                    value: encodeChannelModel(channelId, model || "@default"),
                    label: model ? localCreationModelLabel(model, status) + (catalogOnly ? "（仅展示）" : "") : "网页当前模型",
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
export function useChatMediaDefaults(enabled: boolean, automatic = true) {
    const config = useEffectiveConfig();
    const saved = useCreationPreferencesStore(state => state.preferences.chatDefaults);
    const local = useAssistantLocalMediaOptions(enabled && automatic);
    const defaults: AssistantGenerationPreferences = {};
    for (const slot of mediaSlots) {
        const kind = mediaKind(slot);
        const preferred = saved?.[slot];
        if (preferred && (enabled || !preferred.model.startsWith("local-"))) {
            defaults[slot] = preferred;
            continue;
        }
        if (!automatic || !enabled) continue;
        const api = selectableModelsByCapability(config, kind);
        if (api.some(model => kind !== "audio" || legacyAudioSlot(model) === slot)) continue;
        const choice = local(slot).options.find(option => !option.disabledReason && !option.needsVoice);
        if (choice) defaults[slot] = localMediaPreference(choice);
    }
    return defaults;
}

export function localMediaPreference(option: LocalOption, settings = option.settings): AssistantMediaPreference {
    const { ratio, resolution, voice, durationSeconds, modelParams, thinking } = settings;
    return { model: option.value, size: ratio, resolution, voice, durationSeconds, modelParams, thinking };
}

export function AssistantLocalMediaSettings({ kind, option, value, onChange }: {
    kind: MediaKind;
    option: LocalOption;
    value: AssistantMediaPreference;
    onChange: (value: AssistantMediaPreference) => void;
}) {
    if (option.provider === "gemini-web" || (kind === "audio" && !option.allowVoice)) return null;
    const { size, resolution, voice, durationSeconds, modelParams, thinking } = value;
    return <CanvasNativeGenerationSettings kind={kind} provider={option.provider} allowVoice={option.allowVoice}
        settings={{ ...option.settings, ratio: size, resolution, voice, durationSeconds, modelParams, thinking }}
        onChange={next => onChange(localMediaPreference(option, next))} />;
}
