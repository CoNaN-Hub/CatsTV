import type { AiConfig } from "@/stores/use-config-store";

export function shouldSaveLocalModelConfig({ subscriptionReady, modelConfigReady, channelCount, current, previous }: {
    subscriptionReady: boolean;
    modelConfigReady: boolean;
    channelCount: number;
    current?: AiConfig;
    previous?: AiConfig;
}) {
    if (!subscriptionReady || !modelConfigReady) return false;
    if (channelCount > 0) return true;
    // A CLI-only workspace can change or clear its assistant. Keep the empty-snapshot guard during resets.
    return Boolean(current && previous && !previous.channels.length && (current.assistantModel !== previous.assistantModel ||
        current.assistantThinkingLevel !== previous.assistantThinkingLevel));
}
