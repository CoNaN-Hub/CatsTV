import { test } from "node:test";
import assert from "node:assert/strict";

import { defaultModelCapabilityConfig } from "@/lib/model-capabilities";
import { createModelChannel, defaultConfig, selectableModelsByCapability } from "@/stores/use-config-store";
import { imageToolModelConfig } from "./tools-ai-models";

test("image edit pickers and their initial selection use the same configured, compatible models", () => {
    const protocol = "openai-image";
    const models = ["text-to-image", "multi", "mask"];
    const active = createModelChannel({
        id: "studio", interfaceType: protocol, models, hasApiKey: true,
        modelProfiles: models.map(model => {
            const capabilityConfig = defaultModelCapabilityConfig(protocol, model);
            capabilityConfig.image!.references.maxImages = model === "multi" ? 4 : model === "mask" ? 1 : 0;
            capabilityConfig.image!.references.maskSupported = model === "mask";
            return { model, protocol, capability: "image", capabilityConfig, imageCapabilitiesVersion: "fixture" };
        }),
    });
    const config = {
        ...defaultConfig,
        models: ["retired"],
        channels: [active, { ...active, id: "disabled", enabled: false }, { ...active, id: "empty", hasApiKey: false }],
    };
    for (const [count, masked, expected] of [
        [1, false, ["studio::multi", "studio::mask"]],
        [2, false, ["studio::multi"]],
        [1, true, ["studio::mask"]],
        [2, true, []],
    ] as const) {
        const { pickerConfig } = imageToolModelConfig(config, count, masked);
        assert.deepEqual(pickerConfig.models, expected);
        assert.deepEqual(selectableModelsByCapability(pickerConfig, "image"), expected);
    }
});
