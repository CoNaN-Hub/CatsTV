import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { seedreamImageCapability } from "@/lib/seedream-image";
import type { ImageResolutionTier } from "@/lib/image-resolution-tiers";
import { createModelChannel, defaultConfig, type AiConfig } from "@/stores/use-config-store";
import type { GenerationTask } from "@/services/api/task-center";
import { atelierModelOptions, prepareAtelierGeneration, projectAtelierResult } from "@/services/tool-generation/bridge";
import { visibleToolConfig } from "@/services/tool-generation/model-policy";

const config: AiConfig = {
    ...defaultConfig,
    channels: [
        createModelChannel({
            id: "studio",
            name: "本地模型",
            scope: "system",
            apiKey: "workspace-secret",
            interfaceType: "openai-image",
            models: ["game-image"],
            modelProfiles: [{ model: "game-image", displayName: "Game Image", capability: "image" }],
        }),
    ],
    imageModel: "studio::game-image",
};

describe("Atelier generation bridge", () => {
    it("exposes the configured model without the channel credential", () => {
        const models = atelierModelOptions(config, "image");
        assert.equal(models.length, 1);
        assert.equal(models[0].id, "studio::game-image");
        assert.equal(models[0].label, "Game Image");
        assert.equal(models[0].preferred, true);
        assert.ok(!JSON.stringify(models).includes("workspace-secret"));
    });

    it("ignores cached, hidden, disabled, unconfigured and invalid model channels on both listing and submission", async () => {
        const channel = config.channels[0];
        const catalog = visibleToolConfig({
            ...config,
            models: ["cached::game-image", "game-image"],
            channels: [
                { ...channel, id: "off", enabled: false },
                { ...channel, id: "hidden" },
                { ...channel, id: "missing-key", apiKey: "", hasApiKey: false },
                { ...channel, id: "missing-secret", scope: "user", interfaceType: "volcengine-jimeng-image", hasSecretKey: false },
                { ...channel, id: "bad-url", baseUrl: "invalid" },
                channel,
            ],
        }, ["hidden"]);
        assert.deepEqual(atelierModelOptions(catalog, "image").map(option => option.id), ["studio::game-image"]);
        for (const model of ["game-image", "cached::game-image", "off::game-image", "hidden::game-image", "missing-key::game-image", "missing-secret::game-image", "bad-url::game-image"]) {
            await assert.rejects(prepareAtelierGeneration({ toolId: "edit", model, mode: "image", prompt: "Edit" }, {}, catalog), /模型.*不可用/);
        }
        await assert.rejects(prepareAtelierGeneration({
            toolId: "script", model: "studio::game-image", mode: "text", prompt: "Write",
        }, {}, catalog), /模型.*不可用/);
    });

    it("keeps the vision picker available for models with undeclared image support", async () => {
        const text = {
            ...config,
            channels: [createModelChannel({
                id: "chat", name: "Chat", scope: "system", interfaceType: "chat-completion", hasApiKey: true,
                models: ["undeclared", "text-only", "vision"],
                modelProfiles: [
                    {model: "undeclared", capability: "text"},
                    {model: "text-only", capability: "text", capabilityConfig: {
                        version: 1, text: { references: { promptMaxChars: 32000, maxImages: 0, maxImageBytes: 0, maxVideos: 0, maxVideoBytes: 0 } },
                    }},
                    {model: "vision", capability: "text", capabilityConfig: {
                        version: 1, text: { references: { promptMaxChars: 32000, maxImages: 2, maxImageBytes: 1024, maxVideos: 0, maxVideoBytes: 0 } },
                    }},
                ],
            })],
        };
        const supported = atelierModelOptions(text, "text").map(({id, supportsImageReference}) => [id, supportsImageReference]);
        assert.deepEqual(supported, [["chat::undeclared", undefined], ["chat::text-only", false], ["chat::vision", true]]);
        await assert.rejects(prepareAtelierGeneration({
            toolId: "character-parts", mode: "text", prompt: "Describe", model: "chat::text-only",
            images: [{ resourceId: "input" }],
        }, {}, text), /模型.*不可用/);
    });

    it("uses the selected catalogue tier for a scene preset and for the same tier without a fixed ratio", async () => {
        const model = "dola-seedream-5-0-flash-260915";
        const image = seedreamImageCapability(model)!;
        image.size.presets = [
            {tier: "1k", ratio: "16:9", size: "1536x864", width: 1536, height: 864},
            {tier: "1.5k" as ImageResolutionTier, ratio: "16:9", size: "2048x1152", width: 2048, height: 1152},
        ];
        const seedream = {
            ...config,
            channels: [createModelChannel({
                id: "ark", name: "Ark", scope: "system", interfaceType: "volcengine-ark-image", hasApiKey: true,
                models: [model], modelProfiles: [{
                    model, capability: "image", imageCapabilitiesVersion: "fixture",
                    capabilityConfig: { version: 1, image },
                }],
            })],
            imageModel: `ark::${model}`,
        };
        const request = { toolId: "scene-generation", mode: "image" as const, prompt: "An afternoon forest." };
        const fixed = await prepareAtelierGeneration({
            ...request, options: {aspectRatio: "16:9", resolution: "1.5K"},
        }, {}, seedream);
        const adaptive = await prepareAtelierGeneration({
            ...request, options: {aspectRatio: "Auto", resolution: "1.5K"},
        }, {}, seedream);

        assert.equal(fixed.config.size, "2048x1152");
        assert.equal(adaptive.config.size, "1.5K");
        assert.equal(fixed.config.quality, "auto");
    });

    it("keeps references owned by the workspace and scopes the task operation", async () => {
        const task = await prepareAtelierGeneration({
            toolId: "eight-directions",
            mode: "image",
            prompt: "Generate eight game character views.",
            images: [{ name: "character.png", resourceId: "resource-123" }],
            options: { size: "1024x1024", quality: "low" },
            clientOperationId: "original-request",
        }, { projectId: "canvas-123" }, config);

        assert.equal(task.config.model, "studio::game-image");
        assert.equal(task.config.size, "1024x1024");
        assert.equal(task.metadata?.source, "tool-atelier-eight-directions");
        assert.equal(task.clientOperationId, "atelier:eight-directions:original-request");
        assert.equal(task.projectId, "canvas-123");
        assert.equal(task.referenceImages?.[0].storageKey, "resource:resource-123");
    });

    it("rejects a requested model that is missing instead of billing another model", async () => {
        await assert.rejects(prepareAtelierGeneration({
            toolId: "free-sequence",
            mode: "image",
            prompt: "Draw a looping sequence.",
            model: "unconfigured::other-image",
        }, {}, config), /模型.*不可用/);
    });

    it("requests native decomposition and associates layer metadata with the actual output resource", async () => {
        const model = "doubao-seedream-5-0-pro-260628";
        const seedream = {
            ...config,
            channels: [createModelChannel({
                id: "ark", name: "Ark", scope: "system", interfaceType: "volcengine-ark-image", hasApiKey: true,
                models: [model], modelProfiles: [{ model, capability: "image" }],
            })],
            imageModel: `ark::${model}`,
        };
        assert.equal(atelierModelOptions(seedream, "image")[0].supportsImageLayers, true);
        const command = await prepareAtelierGeneration({
            toolId: "layers", mode: "image", prompt: "Separate the foreground and background.",
            images: [{resourceId: "original-resource"}], options: {imageLayers: true},
        }, {}, seedream);
        assert.equal(command.config.seedreamMode, "layers");
        assert.equal(command.config.size, "auto");

        const task = {
            id: "layers", type: "canvas_image", status: "succeeded", prompt: "Layers",
            clientOperationId: "atelier:layers:native-result", attempts: 1,
            createdAt: "2026-12-10T00:00:00Z", updatedAt: "2026-12-10T00:00:00Z",
            outputs: [{mediaType: "image", outputIndex: 2, resourceId: "foreground-resource"}],
            resultJson: '{"imageLayers":[{"imageIndex":2,"name":"Foreground","z_index":4},{"imageIndex":1,"name":"Missing output"}]}',
        } as GenerationTask;
        const result = projectAtelierResult(task);
        assert.equal(result.imageLayers?.length, 1);
        assert.equal(result.imageLayers?.[0].name, "Foreground");
        assert.equal(result.imageLayers?.[0].zIndex, 4);
        assert.equal(result.images[result.imageLayers?.[0].imageIndex ?? -1]?.resourceId, "foreground-resource");
    });

    it("projects resource-backed outputs without returning private task data", () => {
        const task = {
            id: "test-task", type: "canvas_image", status: "succeeded", prompt: "scene", progress: 100,
            clientOperationId: "atelier:scene-generation:original-request", inputJson: '{"config":{"apiKey":"private-key"}}',
            attempts: 1, createdAt: "2026-12-10T00:00:00Z", updatedAt: "2026-12-10T00:00:00Z",
            outputs: [{ mediaType: "image", outputIndex: 0, resourceId: "scene-result" }],
            resultJson: '{"images":[{"mimeType":"image/png","width":1024,"height":768}]}',
        } as GenerationTask;

        const result = projectAtelierResult(task);
        assert.equal(result.task.toolId, "scene-generation");
        assert.equal(result.images[0]?.resourceId, "scene-result");
        assert.match(result.images[0]?.url ?? "", /\/resources\/scene-result\/file$/);
        assert.equal(result.images[0]?.mimeType, "image/png");
        assert.ok(!JSON.stringify(result).includes("private-key"));
        assert.throws(() => projectAtelierResult({ ...task, clientOperationId: "canvas:somewhere-else" }), { message: "这条任务不属于当前工具" });
        assert.throws(() => projectAtelierResult({ ...task, outputs: [], resultJson: '{"text":"I drew a scene."}' }), /图片/);
    });
});
