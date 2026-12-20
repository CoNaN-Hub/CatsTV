import { useLocalCreationStatus } from "@/hooks/use-local-creation-status";
import { localCreationChannelId, localCreationModelLabel } from "@/lib/creation-channels";
import { availableToolModels, useEffectiveToolConfig } from "@/services/tool-generation/model-policy";
import { runBackendGenerationTask } from "@/services/api/generation-task";
import { rebuildLocalSkill } from "@/services/api/local-creation";
import { encodeChannelModel, modelOptionLabel } from "@/stores/use-config-store";
import { useCreationPreferencesStore } from "@/stores/use-creation-preferences-store";
import { resizeCover } from "./cover";

async function inlineExample(url: string, signal?: AbortSignal) {
    try {
        const response = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000) });
        if (!response.ok) throw new Error();
        return await resizeCover(await response.blob(), "image/png");
    } catch {
        throw new Error("无法读取示例图。请检查图片链接或取消勾选后再重建。");
    }
}

export function useRebuildModel() {
    const config = useEffectiveToolConfig();
    const hidden = useCreationPreferencesStore(state => state.preferences.modelChannels?.hiddenChannelIds);
    const codex = useLocalCreationStatus("codex", !hidden?.includes("local-codex"));
    const antigravity = useLocalCreationStatus("antigravity", !hidden?.includes("local-antigravity"));
    const native = [
        { provider: "codex", title: "Codex", query: codex },
        { provider: "antigravity", title: "Antigravity · 反重力", query: antigravity },
    ] as const;
    const local = native.flatMap(({ provider, title, query }) => {
        const channel = localCreationChannelId(provider);
        if (hidden?.includes(channel) || !query.data?.connected) return [];
        return (query.data.models || []).map(model => ({
            provider, model, value: encodeChannelModel(channel, model),
            label: `本机 ${title} · ${localCreationModelLabel(model, query.data)}`,
        }));
    });
    const remote = availableToolModels(config, "text");
    const models = [...local.map(o => o.value), ...remote];
    const loading = native.some(n => !hidden?.includes(localCreationChannelId(n.provider)) && n.query.isPending);
    const configured = local.find(o => o.value === config.assistantModel);
    // Avoid changing the selected channel while the second catalog is still loading.
    const preferred = configured?.value || (loading ? "" : local[0]?.value || config.textModel);
    return {
        models, preferred, loading,
        options: [...local, ...remote.map(value => ({ value, label: modelOptionLabel(config, value) }))],
        async generate(model: string, prompt: string, image?: string, phase?: (label: string) => void, signal?: AbortSignal) {
            const selected = local.find(o => o.value === model);
            if (selected) {
                if (image && selected.provider === "antigravity") throw new Error("反重力当前仅支持文字重建。");
                if (image) phase?.("正在读取并处理示例图");
                const images = image ? [await inlineExample(image, signal)] : [];
                phase?.("等待本机模型返回文档");
                return (await rebuildLocalSkill(selected.provider, selected.model, prompt, images, signal)).text;
            }
            if (!remote.includes(model)) throw new Error("所选渠道已不可用，请重新选择模型。");
            const result = await runBackendGenerationTask({
                mode: "text", streamText: false, prompt, signal,
                config: { ...config, model, textModel: model, systemPrompt: "" },
                referenceImages: image ? [{ id: "example", name: "示例图", type: "image/png", dataUrl: "", url: image }] : [],
            });
            return result.text || "";
        },
    };
}
