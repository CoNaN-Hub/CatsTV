import { describe, expect, test } from "bun:test";

import { applyModelCatalogConnectionEdit, isModelCatalogKeyPreset, modelCatalogKeyPresets } from "@/pages/settings/settings-model-catalog-config";
import { configWithoutCachedSecrets, createModelChannel, defaultConfig, modelOptionsFromChannels } from "@/stores/use-config-store";

const personal = createModelChannel({ id: "personal", baseUrl: "https://models.example/v1", apiKey: "original", models: ["sample"] });
const unrelated = createModelChannel({ id: "other", baseUrl: "https://models.example/v1", apiKey: "untouched" });
const managed = createModelChannel({ id: "beeftv", pinned: true, credentialRef: "beeftv", baseUrl: "https://api.beeftv.app" });
const config = { ...defaultConfig, channels: [personal, unrelated, managed] };

describe("model catalog connection settings", () => {
    test("applies an address to only the selected channel, while binding credentials to the existing origin", () => {
        const { config: saved } = applyModelCatalogConnectionEdit(config, personal, { kind: "address", value: " https://models.example/v2/ " });
        expect(saved.channels[0]).toMatchObject({ baseUrl: "https://models.example/v2", apiKey: "original" });
        expect(saved.channels.slice(1)).toEqual([unrelated, managed]);
        for (const value of ["https://lookalike.example/v2", "http://models.example/v2", "https://models.example:8443/v2", "https://secret@models.example/v2", "https://models.example/v2?token=value"]) {
            expect(() => applyModelCatalogConnectionEdit(config, personal, { kind: "address", value })).toThrow();
        }
        expect(() => applyModelCatalogConnectionEdit(config, managed, { kind: "key", value: "new-key" })).toThrow();
        expect(() => applyModelCatalogConnectionEdit({ ...config, channels: [{ ...personal, baseUrl: "https://other.example" }] }, personal, { kind: "key", value: "new-key" })).toThrow();
    });

    test("stores and reapplies a named Key through the channel config without exposing alternate generation models", () => {
        const { config: saved, presetId } = applyModelCatalogConnectionEdit(config, personal, { kind: "add-preset", label: "备用", value: " named-key " });
        const [preset] = modelCatalogKeyPresets(saved, personal);
        expect(preset).toMatchObject({ id: presetId, name: "备用", apiKey: "named-key", models: [], enabled: false });
        expect(saved.channels[0]?.apiKey).toBe("original");
        expect(modelOptionsFromChannels(saved.channels)).toEqual(modelOptionsFromChannels(config.channels));
        expect(modelCatalogKeyPresets(saved, unrelated)).toEqual([]);
        expect(configWithoutCachedSecrets(saved).channels.find(isModelCatalogKeyPreset)?.apiKey).toBe("");
        const { config: active } = applyModelCatalogConnectionEdit(saved, personal, { kind: "key", presetId });
        expect(active.channels[0]?.apiKey).toBe("named-key");
        expect(active.channels[1]?.apiKey).toBe("untouched");
        const restoredWithRedaction = configWithoutCachedSecrets(saved);
        expect(() => applyModelCatalogConnectionEdit(restoredWithRedaction, restoredWithRedaction.channels[0]!, { kind: "key", presetId })).toThrow("重新输入");
    });
});
