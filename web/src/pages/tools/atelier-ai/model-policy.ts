import { useMemo } from "react";

import { modelChannelConfigured } from "@/lib/model-channel-display";
import { serviceConnectionError } from "@/lib/model-service-presets";
import { serviceCredentialGuide } from "@/lib/service-credentials";
import { resolveModelChannel, selectableModelsByCapability, useEffectiveConfig, type AiConfig, type ModelCapability } from "@/stores/use-config-store";
import { useCreationPreferencesStore } from "@/stores/use-creation-preferences-store";

// Callers pass the effective configuration after applying account permissions.
// Validate the address separately so managed credentials and keyless models work too.
export function visibleToolConfig(config: AiConfig, hidden = useCreationPreferencesStore.getState().preferences.modelChannels?.hiddenChannelIds) {
    const channels = config.channels.filter(channel => {
        if (channel.enabled === false || hidden?.includes(channel.id) || serviceConnectionError(channel, { requireCredential: false })) return false;
        // System services can keep both credentials on the server. User services
        // using a signed protocol must also have their second key configured.
        if (channel.scope === "system") return true;
        const guide = serviceCredentialGuide(channel);
        return !guide.conflict && (!guide.secretKeyRequired || channel.hasSecretKey === true || Boolean(channel.secretKey?.trim()));
    });
    return { ...config, channels };
}

export function useEffectiveToolConfig() {
    const config = useEffectiveConfig();
    const hidden = useCreationPreferencesStore(state => state.preferences.modelChannels?.hiddenChannelIds);
    return useMemo(() => visibleToolConfig(config, hidden), [config, hidden]);
}

export function availableToolModels(config: AiConfig, mode: ModelCapability): string[] {
    const visible = visibleToolConfig(config);
    return selectableModelsByCapability(visible, mode).filter(id => modelChannelConfigured(resolveModelChannel(visible, id), id));
}
