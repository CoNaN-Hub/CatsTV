import type { ModelChannel } from "@/stores/use-config-store";

export const MANAGED_BEEFTV_CREDENTIAL_REF = "beeftv";

export function isBuiltinBeefTVChannel(channel: Pick<ModelChannel, "id" | "pinned">) {
    return channel.id === "beeftv" && channel.pinned === true;
}

export function channelHasManagedBeefTVCredential(channel: Pick<ModelChannel, "id" | "pinned" | "credentialRef" | "hasApiKey">) {
    if (!isBuiltinBeefTVChannel(channel)) return false;
    return channel.credentialRef === MANAGED_BEEFTV_CREDENTIAL_REF || channel.hasApiKey === true;
}

/** 旧后端与浏览器快照可能保留未连接的官方占位。 */
export function isEmptyBeefTVPlaceholder(channel: ModelChannel) {
    return isBuiltinBeefTVChannel(channel) && !channelHasManagedBeefTVCredential(channel)
        && !channel.hasSecretKey && !channel.apiKey?.trim() && !channel.secretKey?.trim()
        && !channel.headers?.length && !channel.models?.length && !channel.modelProfiles?.length;
}
