import { LL2_CHANNEL_ID, YSDUI_CHANNEL_ID } from "@/lib/builtin-service-presets";
import { channelAllowsEmptyAPIKey, servicePresetFor } from "@/lib/model-service-presets";
import { localCreationChannelId } from "@/lib/creation-channels";
import type { LocalCreationProvider } from "@/services/api/local-creation";
import { channelHasGenerationCredential, isBuiltinCatsTVChannel, isChannelModelEnabled, type ModelChannel } from "@/stores/use-config-store";
import type { ModelChannelDisplayPreferences } from "@/stores/use-creation-preferences-store";

export function modelChannelConfigured(channel: ModelChannel, model?: string) {
    return isChannelModelEnabled(channel, model || "") && channel.models.length > 0 &&
        (channel.hasApiKey === true || channelHasGenerationCredential(channel, model) || channelAllowsEmptyAPIKey(channel));
}

export function modelChannelVisible(channel: ModelChannel, preferences?: ModelChannelDisplayPreferences, model?: string) {
    return isChannelModelEnabled(channel, model || "") && !preferences?.hiddenChannelIds.includes(channel.id) &&
        (!preferences?.hideUnconfigured || modelChannelConfigured(channel, model));
}

export const modelChannelGroups = [
    { id: "gateway", label: "中转聚合网关" },
    { id: "platform", label: "第三方模型平台" },
    { id: "official", label: "官方与本地工具" },
    { id: "custom", label: "自定义渠道" },
] as const;

export type ModelChannelGroup = typeof modelChannelGroups[number]["id"];

export const nativeModelChannelGroups = {
    dreamina: "official", pippit: "official", codex: "official", antigravity: "official", "gemini-web": "official", "google-flow": "official",
    lovart: "platform", libtv: "platform",
} as const satisfies Record<LocalCreationProvider, ModelChannelGroup>;

export const nativeModelProviders = Object.keys(nativeModelChannelGroups) as LocalCreationProvider[];
export const nativeModelProviderById = new Map(nativeModelProviders.map(provider => [localCreationChannelId(provider), provider]));

const modelPlatformDomains = {
    "fal.ai": "Fal", "fal.run": "Fal", "metaso.cn": "Metaso", "openrouter.ai": "OpenRouter",
    "runware.ai": "Runware", "runninghub.cn": "RunningHub",
};

export function modelPlatformIcon(channel: ModelChannel) {
    const host = URL.canParse(channel.baseUrl) ? new URL(channel.baseUrl).hostname : "";
    return Object.entries(modelPlatformDomains).find(([domain]) => host === domain || host.endsWith(`.${domain}`))?.[1];
}

export function modelChannelGroup(channel: ModelChannel, preset = servicePresetFor(channel)): ModelChannelGroup {
    if (preset === LL2_CHANNEL_ID || preset === YSDUI_CHANNEL_ID || channel.interfaceType?.startsWith("newapi-")) return "gateway";
    if (isBuiltinCatsTVChannel(channel) || preset === "openai" || preset === "gemini" || preset === "ark") return "official";

    if (channel.ownerPluginId || modelPlatformIcon(channel)) return "platform";
    return channel.scope === "system" ? "official" : "custom";
}
