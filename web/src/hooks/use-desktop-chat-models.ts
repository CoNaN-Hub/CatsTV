import { localCreationChannelId, localCreationModelLabel } from "@/lib/creation-channels";
import type { LocalCreationStatus } from "@/services/api/local-creation";
import { encodeChannelModel, useConfigStore } from "@/stores/use-config-store";
import { useCreationPreferencesStore } from "@/stores/use-creation-preferences-store";
import { useLocalCreationStatus } from "./use-local-creation-status";

export function desktopChatOptions(provider: "codex" | "antigravity", status?: LocalCreationStatus) {
    const channel = provider === "codex" ? "Codex" : "Antigravity";
    return (status?.connected ? status.models ?? [] : []).map(model => ({
        value: encodeChannelModel(localCreationChannelId(provider), model),
        label: localCreationModelLabel(model, status), channel,
    }));
}

export function useDesktopChatOptions(enabled: boolean, selected: string) {
    const codex = useLocalCreationStatus("codex", enabled);
    const antigravity = useLocalCreationStatus("antigravity", enabled);
    const hidden = useCreationPreferencesStore(state => state.preferences.modelChannels?.hiddenChannelIds);
    if (!enabled) return [];
    return [...desktopChatOptions("codex", codex.data), ...desktopChatOptions("antigravity", antigravity.data)]
        .filter(option => option.value === selected || !hidden?.includes(option.value.split("::")[0]));
}

export function setAssistantSelection(value: string) {
    const store = useConfigStore.getState();
    if (store.config.assistantModel === value) return;
    store.replaceConfig({ ...store.config, assistantModel: value, assistantThinkingLevel: undefined });
}
