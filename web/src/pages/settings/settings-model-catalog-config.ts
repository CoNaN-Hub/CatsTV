import { nanoid } from "nanoid";

import { cleanChannelBaseUrl, isRawChannelBaseUrl, isSystemProxyBaseUrl, normalizeChannelBaseUrl } from "@/lib/channel-url";
import { channelConnectionSignature, createModelChannel, type AiConfig, type ModelChannel } from "@/stores/use-config-store";

const KEY_PRESET_PREFIX = "model-catalog-key/";

function presetOwnerPrefix(channelId: string) {
    return `${KEY_PRESET_PREFIX}${encodeURIComponent(channelId)}/`;
}

export function isModelCatalogKeyPreset(channel: ModelChannel) {
    return channel.id.startsWith(KEY_PRESET_PREFIX) && channel.enabled === false && channel.models.length === 0;
}

export function canEditCatalogConnection(channel: ModelChannel) {
    return channel.scope !== "system" && !channel.pinned && !channel.credentialRef && !channel.ownerPluginId && !isModelCatalogKeyPreset(channel);
}

function parseCatalogAddress(value: string) {
    const clean = cleanChannelBaseUrl(value);
    if (!/^https?:\/\//i.test(clean) || clean.includes("\\") || isSystemProxyBaseUrl(clean)) return undefined;
    try {
        const url = new URL(clean);
        if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password && !url.hash) return url;
    } catch {
        return undefined;
    }
    return undefined;
}

export function catalogDisplayAddress(value: string) {
    const parsed = parseCatalogAddress(value);
    if (!parsed) return "";
    return `${parsed.origin}${parsed.pathname === "/" ? "" : parsed.pathname}${isRawChannelBaseUrl(value) ? "#" : ""}`;
}

function ownedPresets(config: AiConfig, channel: ModelChannel) {
    return config.channels.filter(preset => isModelCatalogKeyPreset(preset) && preset.id.startsWith(presetOwnerPrefix(channel.id)));
}

export function modelCatalogKeyPresets(config: AiConfig, channel: ModelChannel) {
    const origin = parseCatalogAddress(channel.baseUrl)?.origin;
    return origin ? ownedPresets(config, channel).filter(preset => parseCatalogAddress(preset.baseUrl)?.origin === origin) : [];
}

export function removeModelCatalogKeyPresets(config: AiConfig, channelId: string) {
    return config.channels.filter(channel => !isModelCatalogKeyPreset(channel) || !channel.id.startsWith(presetOwnerPrefix(channelId)));
}

export type CatalogConnectionEdit =
    | { kind: "address"; value: string }
    | { kind: "key"; value?: string; presetId?: string }
    | { kind: "add-preset"; label: string; value: string }
    | { kind: "remove-preset"; presetId: string };

export function applyModelCatalogConnectionEdit(config: AiConfig, editing: ModelChannel, edit: CatalogConnectionEdit): { config: AiConfig; presetId?: string } {
    const stored = config.channels?.find(item => item.id === editing.id);
    if (!stored) throw new Error("请选择可编辑的个人渠道");
    const channel = createModelChannel(stored);
    if (!canEditCatalogConnection(channel)) throw new Error("请选择可编辑的个人渠道");
    if (channelConnectionSignature(channel) !== channelConnectionSignature(editing)) throw new Error("渠道连接已更新，请重新填写后保存");

    const apply = (patch: Partial<ModelChannel>) => ({ config: { ...config, channels: config.channels.map(item => item === stored ? { ...stored, ...patch } : item) } });
    const address = parseCatalogAddress(channel.baseUrl);
    if (edit.kind === "address") {
        const next = parseCatalogAddress(edit.value);
        if (!next || edit.value.includes("?")) throw new Error("请填写不含账号、密码或查询参数的 HTTP 或 HTTPS 地址");
        if (address?.origin !== next.origin && channel.baseUrl.trim()) {
            throw new Error("更换服务地址的域名、协议或端口，请在 API 接入添加对应服务");
        }
        return apply({ baseUrl: normalizeChannelBaseUrl(edit.value) });
    }

    if (!address) throw new Error("请先设置有效的服务地址");
    const presets = modelCatalogKeyPresets(config, channel);
    if (edit.kind === "remove-preset") {
        if (!presets.some(preset => preset.id === edit.presetId)) throw new Error("找不到此渠道的 Key 预设");
        return { config: { ...config, channels: config.channels.filter(item => item.id !== edit.presetId) } };
    }

    const enteredKey = edit.value?.trim();
    if (edit.kind === "key") {
        const preset = presets.find(item => item.id === edit.presetId);
        if (edit.presetId && !preset) throw new Error("此 Key 预设与当前渠道地址不匹配");
        const value = enteredKey || preset?.apiKey?.trim();
        if (!value || value === "__CATSTV_REDACTED__") {
            throw new Error(preset ? "此连接隐藏了已保存的 Key，请重新输入 Key 后保存" : "请输入 API Key");
        }
        return apply({ apiKey: value, hasApiKey: true });
    }

    const label = edit.label.trim();
    if (!label || !enteredKey || enteredKey === "__CATSTV_REDACTED__") throw new Error("请填写自定义标签和新 Key");
    if (presets.some(preset => preset.name === label)) throw new Error("此渠道已有同名 Key 预设");
    // The local model configuration already encrypts channel credentials. The
    // disabled record has no models, and can only supply a Key to its owner at
    // the matching origin after an explicit Save action.
    const preset = createModelChannel({
        id: `${presetOwnerPrefix(channel.id)}${nanoid()}`,
        name: label,
        baseUrl: address.origin,
        apiFormat: channel.apiFormat,
        apiKey: enteredKey,
        hasApiKey: true,
        enabled: false,
    });
    return { config: { ...config, channels: [...config.channels, preset] }, presetId: preset.id };
}
