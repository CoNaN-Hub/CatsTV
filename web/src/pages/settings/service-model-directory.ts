import { applyFetchedChannelModelCatalog, catalogModelMapping, type ChannelModelCatalogItem } from "@/lib/channel-model-catalog";
import type { ModelProtocolDefinition } from "@/lib/model-protocols";
import { serviceModelProfile } from "@/lib/model-service-presets";
import { serviceCredentialGuide } from "@/lib/service-credentials";
import type { ChannelModelFetchResult } from "@/services/api/image-models";
import { isBuiltinBeefTVChannel, type ModelChannel } from "@/stores/use-config-store";

// 未勾选的目录模型仍可在详情中找到。只收录可用同一份凭证、协议明确的模型。
export function includePausedModels(channel: ModelChannel, catalog: ChannelModelCatalogItem[], protocols: ModelProtocolDefinition[]): ModelChannel {
    if (!catalog.length || isBuiltinBeefTVChannel(channel)) return channel;
    const { kind } = serviceCredentialGuide(channel, protocols);
    if (kind === "mixed" || kind === "signature") return channel;
    const known = new Set(channel.models);
    const profiles = new Map(channel.modelProfiles?.map(profile => [profile.model, profile]));
    const added: string[] = [];
    for (const item of catalog) {
        if (!item.id || known.has(item.id) || catalogModelMapping(item).skipGeneration) continue;
        const profile = serviceModelProfile(channel, item, protocols);
        if (!profile.protocol || serviceCredentialGuide({ ...channel, models: [item.id], modelProfiles: [profile] }, protocols).kind !== kind) continue;
        known.add(item.id);
        added.push(item.id);
        profiles.set(item.id, profile);
    }
    if (!added.length) return channel;
    return {
        ...channel,
        models: [...channel.models, ...added],
        disabledModels: [...new Set([...(channel.disabledModels ?? []), ...added])],
        modelProfiles: [...profiles.values()],
    };
}

export function refreshServiceDirectory(channel: ModelChannel, result: ChannelModelFetchResult, protocols: ModelProtocolDefinition[]) {
    const refreshed = applyFetchedChannelModelCatalog(channel, result);
    const catalog = new Map(result.catalog.map(item => [item.id, item]));
    for (const id of result.models) if (!catalog.has(id)) catalog.set(id, { id });
    return includePausedModels(refreshed, [...catalog.values()], protocols);
}
