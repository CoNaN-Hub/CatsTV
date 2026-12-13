import { expect, test } from "bun:test";
import { assistantModelOptions, resolveAssistantModel } from "@/lib/assistant-model";
import { buildGenerationConfig } from "@/lib/canvas/canvas-generation-config";
import { applyFetchedChannelModelCatalog } from "@/lib/channel-model-catalog";
import { withChannels } from "@/lib/managed-beeftv-catalog";
import { mediaReviewModelOptions } from "@/lib/media-review-model";
import { mergeSavedServiceChannel } from "@/lib/model-service-presets";
import { backendProviderConfig } from "@/services/api/generation-task";
import { requestImageQuestion } from "@/services/api/image";
import {
    createModelChannel, defaultConfig, normalizeConfigSnapshot, normalizeModelOptionValue,
    resolveModelRequestConfig, selectableModelsByCapability, useConfigStore,
} from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const review = "wand-vega-vl-1.0-flash";
const original = createModelChannel({
    id: "studio", legacyIds: ["old"], modelAliases: { retired: "chat" },
    apiKey: "test-key", baseUrl: "https://studio.example/v1", models: ["chat", review, "paint"],
    modelProfiles: [
        { model: "chat", capability: "text", protocol: "chat-completion" },
        { model: review, capability: "text", protocol: "chat-completion" },
        { model: "paint", capability: "image", protocol: "openai-image" },
    ],
});

test("服务总开关不覆盖模型开关，编辑、刷新及重新加载后仍可恢复", () => {
    const paused = { ...original, enabled: false, disabledModels: [review] };
    const config = withChannels(defaultConfig, [paused]);
    expect(config.models).toEqual([]);
    expect(assistantModelOptions(config)).toEqual([]);
    expect(config.apiKey).toBe("");
    const edited = mergeSavedServiceChannel(config, { ...original, apiKey: "new-key" }, "compatible");
    const refreshed = applyFetchedChannelModelCatalog(edited.mergedChannel, { models: ["chat", review], catalog: [] });
    const restored = normalizeConfigSnapshot({ config: { channels: [refreshed] } }).config;
    expect(restored.channels[0]).toMatchObject({ enabled: false, apiKey: "new-key", models: original.models, disabledModels: [review] });
    expect(restored.models).toEqual([]);
    const on = withChannels(restored, [{ ...restored.channels[0]!, enabled: true }]);
    expect(on.imageModel).toBe("studio::paint");
    expect(on.textModel).toBe("studio::chat");
    expect(assistantModelOptions(on)).toEqual(["studio::chat"]);
    expect(mediaReviewModelOptions(on)).toEqual([]);
    expect(mediaReviewModelOptions(withChannels(on, [original]))).toEqual([`studio::${review}`]);
});

test("旧节点指定的渠道或模型被停用时，不会换用同名服务、旧别名或已有密钥发起请求", async () => {
    const backup = { ...original, id: "backup", legacyIds: [], apiKey: "another-key" };
    const selection = "old::retired";
    const node: CanvasNodeData = {
        id: "node", title: "test", type: CanvasNodeType.Text, position: { x: 0, y: 0 },
        width: 320, height: 180, metadata: { model: selection },
    };
    for (const state of [{ enabled: false }, { disabledModels: ["chat"] }]) {
        const config = withChannels({ ...defaultConfig, assistantModel: selection }, [backup, { ...original, ...state }]);
        expect(normalizeModelOptionValue(selection, config.channels)).toBe("");
        expect(resolveAssistantModel(config)).toBe("");
        expect(selectableModelsByCapability(config, "text")).not.toContain("studio::chat");
        expect(backendProviderConfig({ ...config, model: "backup::chat" })).toMatchObject({ localChannelId: "backup", apiKey: "another-key" });
        const generation = buildGenerationConfig(config, node, "text");
        expect(useConfigStore.getState().isAiConfigReady(generation, generation.model)).toBe(false);
        expect(resolveModelRequestConfig(generation, generation.model).apiKey).toBe("");
        expect(() => backendProviderConfig(generation)).toThrow("停用");
        await expect(requestImageQuestion(generation, [], () => {})).rejects.toThrow("停用");
    }
    const config = withChannels(defaultConfig, [backup, original]);
    expect(backendProviderConfig({ ...config, model: selection })).toMatchObject({ localChannelId: "studio", channelId: "", model: "chat", apiKey: "test-key" });
    expect(() => backendProviderConfig({ ...config, model: "gone::chat" })).toThrow("移除");
});
