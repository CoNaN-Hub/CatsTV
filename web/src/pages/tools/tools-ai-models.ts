import { modelCompatibilityError, type ModelRequirements } from "@/lib/model-selection";
import { encodeChannelModel, type AiConfig } from "@/stores/use-config-store";
import { availableToolModels } from "@/services/tool-generation/model-policy";

export function imageToolModelConfig(config: AiConfig, imageCount: number, imageMask: boolean) {
    const requirements: ModelRequirements = {
        capability: "image",
        input: { textCount: 1, imageCount, videoCount: 0, audioCount: 0, characterCount: 0 },
        imageMask,
    };
    const models = availableToolModels(config, "image").filter(id => !modelCompatibilityError(config, id, requirements));
    // ModelPicker rebuilds options from channels, so drop unavailable entries there too.
    const available = new Set(models);
    const channels = config.channels.map(channel => ({
        ...channel,
        models: channel.models.filter(name => available.has(encodeChannelModel(channel.id, name))),
    })).filter(channel => channel.models.length > 0);
    return { pickerConfig: { ...config, channels, models }, requirements };
}
