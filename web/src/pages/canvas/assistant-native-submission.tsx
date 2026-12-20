import { useEffect } from "react";
import { useLocalCreationStatus } from "@/hooks/use-local-creation-status";
import { imagePromptOptions } from "@/lib/canvas/image-prompt-ratio";
import { externalProviderLabel, localCreationModelLabel } from "@/lib/creation-channels";
import type { ChatNativeGeneration, NativeTurnDrafts } from "../chat/chat-native-drafts";
import { useNativeEstimate } from "./native-generation-cost";
import { useNativeModelSettings } from "./use-native-model-settings";

type Common = { canvasId: string; generation: ChatNativeGeneration; onBlocked: (reason: string) => void };

// Use the same catalog, settings, pricing and persist-before-submit path as
// the manual composer. No action is taken on a provider's separate quote.
function SubmitOne({ canvasId, generation, draft, onBlocked }: Common & { draft: NativeTurnDrafts[number] }) {
    const { choice, kind, provider, model, node, turnId, automatic } = draft;
    const { size: ratio, resolution, durationSeconds, modelParams, thinking, voice } = choice;
    const prompt = node.metadata?.prompt?.trim();
    const channel = useLocalCreationStatus(provider);
    const flags = imagePromptOptions(provider === "lovart" ? channel.data : undefined, kind, model, prompt || "");
    const control = useNativeModelSettings({
        provider, kind, flags, enabled: true, hasFirstFrame: !!automatic?.reference?.firstFrame,
        settings: { model, ratio, resolution, durationSeconds, modelParams, thinking, voice },
        allowVoice: kind === "audio" && provider === "libtv" && (draft.label === "配音" || !!voice), onChange: () => {},
    });
    const estimate = useNativeEstimate({ provider, canvasId, kind, settings: control.settings, control,
        status: channel.data, invalid: channel.isError, hasReference: !!automatic?.reference });
    useEffect(() => {
        if (!prompt || !automatic || !generation.enabled || channel.isFetching || control.refreshing || estimate.loading) return;
        const label = externalProviderLabel[provider];
        const reason = channel.isError ? "无法读取" + label + "的连接状态。" :
            !estimate.connected ? label + " 尚未连接。" : !model || !estimate.inCatalog ? label + " 当前没有指定的模型。" :
            control.unavailable ? "未能核实模型规格。" : control.error || control.adjustment ||
            (control.voiceInput && !control.settings.voice?.trim() ? "请先选择配音音色。" : undefined);
        if (reason) return onBlocked(reason + " 已保留提示词，请核对后再生成。");
        if (!model || !automatic.claim()) return;
        const failed = () => onBlocked("本机未能确认提交结果，已停止自动提交。");
        void generation.submit(node.id, { ...control.settings, ...automatic.reference, assistantTurnId: turnId, kind, provider,
            modelLabel: localCreationModelLabel(model, channel.data), request: { prompt } })
            .then(accepted => { if (!accepted) failed(); }, failed);
    }, [automatic, channel, control, estimate, generation, kind, model, node.id, onBlocked, prompt, provider, turnId]);
    return null;
}

// Keep the dispatcher on the canvas even while the conversation is closed.
// Consume the same scheduled drafts as the crew and progress cards.
export function AssistantNativeSubmission({ drafts, ...props }: Common & { drafts: NativeTurnDrafts }) {
    return drafts.map(draft => draft.automatic && !draft.automatic.queueReason
        ? <SubmitOne key={draft.node.id} {...props} draft={draft}/> : null);
}
