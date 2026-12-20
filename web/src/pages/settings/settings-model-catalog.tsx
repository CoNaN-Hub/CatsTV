import { CanvasNativeGenerationSettings } from "../canvas/canvas-native-generation-settings";
import "../canvas/canvas-native-node-controls.css";
import { mediaKind, mediaLabels, supportsAudioSlot, legacyAudioSlot, type MediaSlot } from "@/lib/canvas/media-slots";
import { App, Button, Input, Popconfirm, Select, Switch } from "antd";
import { AudioLines, Box, FlaskConical, Image, MessageSquare, Mic, Music, Plug, Search, Video } from "lucide-react";
import { useQueries } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";

import { ModelLogo } from "@/components/model-logo";
import { localCreationStatusOptions } from "@/hooks/use-local-creation-status";
import { useCreationPreferencesStore } from "@/stores/use-creation-preferences-store";
import { conversationMediaModels, disconnectedCatalogDetail, localCreationChannelId, geminiFlowShotExplorer, creationModelBrand, externalProviderLabel, localCreationConnected, localCreationModelLabel, localCreationModels, localCreationProviderIcon, localCreationProvidersByKind } from "@/lib/creation-channels";
import type { LocalCreationProvider, LocalCreationStatus } from "@/services/api/local-creation";
import { isLocalWorkspaceMode } from "@/services/workspace-mode";

import { testChannelModelConnection } from "@/lib/model-connection-test";
import { scopedLocalStorage } from "@/lib/user-scope";
import { encodeChannelModel, channelHasGenerationCredential, channelModelProfile, modelDisplayName, modelOptionName, resolveModelChannel, resolveModelRequestConfig, selectableModelsByCapability, useConfigStore, type AiConfig, type ModelCapability, type ModelChannel } from "@/stores/use-config-store";
import { currentModelConnectionReceipt, modelConnectionTestSignature, useModelConnectionTests } from "@/stores/use-model-connection-tests";
import { catalogDisplayAddress } from "./settings-model-catalog-config";
import { SettingsModelCatalogConnection } from "./settings-model-catalog-connection";
import "./settings-model-catalog.css";

export const modelCatalogSections = [
    { id: "text", label: "对话", icon: MessageSquare },
    { id: "image", label: "图片", icon: Image },
    { id: "video", label: "视频", icon: Video },
    { id: "3d", label: "3D", icon: Box },
    { id: "music", label: "背景音乐", icon: Music },
    { id: "soundEffect", label: "音效", icon: AudioLines },
    { id: "speech", label: "配音", icon: Mic },
] as const;

export type ModelCatalogSection = typeof modelCatalogSections[number]["id"];

export function modelCatalogs(config: AiConfig): Record<ModelCatalogSection, string[]> {
    const audio = selectableModelsByCapability(config, "audio");

    return {
        text: selectableModelsByCapability(config, "text"),
        image: selectableModelsByCapability(config, "image"),
        video: selectableModelsByCapability(config, "video"),
        "3d": [],
        music: audio.filter(value => legacyAudioSlot(value) === "music"),
        soundEffect: audio.filter(value => legacyAudioSlot(value) === "soundEffect"),
        speech: audio.filter(value => legacyAudioSlot(value) === "speech"),
    };
}

const modelFamilies = [
    { id: "Gemini", label: "Gemini", terms: /\b(gemini|imagen|veo)\b/i },
    { id: "OpenAI", label: "OpenAI", terms: /\b(openai|gpt|o[1-4]|dall-e|sora)\b/i },
    { id: "DeepSeek", label: "DeepSeek", terms: /\bdeepseek\b/i },
    { id: "Claude", label: "Claude", terms: /\b(claude|anthropic)\b/i },
    { id: "Kimi", label: "Kimi", terms: /\b(kimi|moonshot)\b/i },
    { id: "Grok", label: "Grok", terms: /\b(grok|xai)\b/i },
    { id: "Minimax", label: "MiniMax", terms: /\b(minimax|hailuo)\b/i },
    { id: "Zhipu", label: "智谱", terms: /\b(zhipu|chatglm|glm|cogview|cogvideo)\b|智谱/i },
    { id: "Qwen", label: "通义", terms: /\b(qwen|wan|wanx)\b|通义/i },
    { id: "Volcengine", label: "豆包", terms: /\b(doubao|seedream|seedance)\b|豆包/i },
];

const defaultKeys = { text: "textModel", image: "imageModel", video: "videoModel" } as const;

function catalogRows(config: AiConfig, models: string[]) {
    return models.map(value => {
        const channel = resolveModelChannel(config, value);
        const model = modelOptionName(value);
        const name = modelDisplayName(config, value);
        const icon = channelModelProfile(channel, model)?.icon;
        const family = modelFamilies.find(item => item.id.toLowerCase() === icon?.toLowerCase())
            || modelFamilies.find(item => item.terms.test(`${name} ${model}`))
            || { id: `channel/${channel.id}`, label: channel.publicAlias || channel.name };
        return { value, channel, model, name, icon, family };
    });
}

function readInfrequentModels(key: string): Set<string> {
    try {
        const values: unknown = JSON.parse(scopedLocalStorage.getItem(key) || "[]");
        return new Set(Array.isArray(values) ? values.filter(value => typeof value === "string") : []);
    } catch {
        return new Set();
    }
}

function catalogTestCapability(section: ModelCatalogSection): ModelCapability | undefined {
    if (section === "3d") return undefined;
    return section === "text" ? "text" : mediaKind(section);
}

// Lovart lists audio in its catalog, but the current plugin only submits images and videos.
function catalogOnly(provider: LocalCreationProvider, capability?: string | null) {
    return provider === "lovart" && capability === "audio";
}

const audioToolLabels: Record<string, string> = {
    music: "配乐", clipMusic: "片段配乐", soundEffect: "音效", speech: "配音",
    voiceDesign: "音色生成", voiceClone: "音色克隆", voiceSeparation: "人声分离", other: "其他音频",
};

function externalModels(section: ModelCatalogSection, provider: LocalCreationProvider, status?: LocalCreationStatus) {
    const kind = catalogTestCapability(section);
    if (!kind || !status || (!catalogOnly(provider, kind) && !localCreationProvidersByKind[kind].includes(provider))) return [];
    const models = localCreationModels(status, kind);
    if (kind === "text") return models;
    const choices = conversationMediaModels(provider, kind, status).map(model => model ?? "@default");
    if (models.includes(geminiFlowShotExplorer)) choices.push(geminiFlowShotExplorer);
    return choices.filter(model => {
        if (kind !== "audio") return true;
        return section !== "text" && section !== "3d" && supportsAudioSlot(section, provider, model, status.audioTools?.[model]);
    });
}

export function useExternalModelCounts(open: boolean) {
    const providers = open && isLocalWorkspaceMode() ? [...new Set(Object.values(localCreationProvidersByKind).flat())] : [];
    const statuses = useQueries({ queries: providers.map(provider => localCreationStatusOptions(provider)) });
    return (section: ModelCatalogSection, apiCount: number) => {
        const kind = catalogTestCapability(section);
        const pending = providers.some((provider, i) => kind && localCreationProvidersByKind[kind].includes(provider) && statuses[i].isLoading);
        const total = providers.reduce((count, provider, i) => count + (kind && !catalogOnly(provider, kind) && !statuses[i].isError && localCreationConnected(statuses[i].data, provider, kind)
            ? externalModels(section, provider, statuses[i].data).length : 0), apiCount);
        return pending ? "…" : total;
    };
}

function DefaultAction({ kind, model, active, needsVoice }: {
    kind: MediaSlot; model: string; active: boolean; needsVoice: boolean;
}) {
    const [voice, setVoice] = useState("");
    const setDefault = useCreationPreferencesStore(state => state.setChatDefault);
    if (active) return <Button type="link" size="small" title="取消对话默认模型" onClick={() => setDefault(kind)}>对话默认 ✓</Button>;
    return <>
        {needsVoice && <Input size="small" placeholder="先填写音色 ID" aria-label="默认音色 ID" maxLength={128}
            value={voice} onChange={e => setVoice(e.target.value)} />}
        <Button size="small" disabled={needsVoice && !voice.trim()} onClick={() =>
            setDefault(kind, { model, voice: needsVoice ? voice.trim() : undefined })}>设为默认</Button>
    </>;
}

export function SettingsModelCatalog({ config, models, section, onManage, onManageExternal }: {
    config: AiConfig;
    models: string[];
    section: ModelCatalogSection;
    onManage: (channelId?: string, model?: string) => void;
    onManageExternal?: (provider: LocalCreationProvider) => void;
}) {
    const { message } = App.useApp();
    const [query, setQuery] = useState("");
    const [channelId, setChannelId] = useState("");
    const [familyId, setFamilyId] = useState("");
    const [showInfrequent, setShowInfrequent] = useState(false);
    const preferenceKey = `settings:model-catalog:infrequent:${section}`;
    const [infrequent, setInfrequent] = useState(() => readInfrequentModels(preferenceKey));
    const [testing, setTesting] = useState("");
    const activeTest = useRef("");
    const { receipts, record } = useModelConnectionTests();
    const rows = useMemo(() => catalogRows(config, models), [config, models]);
    const testCapability = catalogTestCapability(section);
    const kind = section === "text" || section === "3d" ? undefined : section;
    const preferred = useCreationPreferencesStore(state => kind && state.preferences.chatDefaults?.[kind]);
    const setDefault = useCreationPreferencesStore(state => state.setChatDefault);
    const channelLabel = (provider: LocalCreationProvider) =>
        section === "music" && provider === "google-flow" ? "Flow Music" : externalProviderLabel[provider];
    const providers = testCapability && isLocalWorkspaceMode()
        ? localCreationProvidersByKind[testCapability].concat(testCapability === "audio" ? ["lovart"] : []).filter(provider => section === "music" || testCapability !== "audio" || provider !== "google-flow") : [];
    const statuses = useQueries({ queries: providers.map(provider => localCreationStatusOptions(provider, true, true)) });
    const externalCatalogs = providers.flatMap((provider, index) => {
        if (!testCapability) return [];
        const status = statuses[index];
        const models = externalModels(section, provider, status.data);
        return [{ provider, status, models, connected: !status.isError && !catalogOnly(provider, testCapability) && localCreationConnected(status.data, provider, testCapability) }];
    });
    const channels = new Map(rows.map(({ channel }) => [channel.id, channel.publicAlias || channel.name]));
    externalCatalogs.forEach(({ provider }) => channels.set(`local-${provider}`, channelLabel(provider)));
    const families = new Map<string, { id: string; label: string }>();
    const activeFamilies = new Set(rows.map(row => row.family.id));
    modelFamilies.forEach(family => { if (activeFamilies.has(family.id)) families.set(family.id, family); });
    rows.forEach(({ family }) => { if (!families.has(family.id)) families.set(family.id, family); });
    const activeChannelId = channels.has(channelId) ? channelId : "";
    const activeFamilyId = families.has(familyId) ? familyId : "";
    const filter = query.trim().toLowerCase();
    const visible = rows.filter(row => (!activeChannelId || row.channel.id === activeChannelId) && (!activeFamilyId || row.family.id === activeFamilyId) &&
        (showInfrequent || !infrequent.has(row.value)) && (!filter || [row.value, row.name, row.family.label].some(text => text.toLowerCase().includes(filter))));
    const defaultKey = section in defaultKeys ? defaultKeys[section as keyof typeof defaultKeys] : undefined;

    const externalVisible = externalCatalogs.flatMap(group => {
        const channel = `local-${group.provider}`;
        if (activeFamilyId || (activeChannelId && activeChannelId !== channel)) return [];
        const models = group.models.filter(model => !filter || [model, localCreationModelLabel(model, group.status.data), channelLabel(group.provider)].some(
            text => text.toLowerCase().includes(filter),
        ));
        const audioCatalog = testCapability === "audio" ? [...new Set(group.status.data?.audioModels)].flatMap(model => {
            const label = localCreationModelLabel(model, group.status.data);
            const roles = group.status.data?.audioTools?.[model]?.map(tool => audioToolLabels[tool] ?? tool).join(" · ")
                || (group.provider === "google-flow" ? "配乐" : "未标明用途");
            return !filter || [model, label, roles, channelLabel(group.provider)].some(text => text.toLowerCase().includes(filter))
                ? [{ model, label, roles }] : [];
        }) : [];
        return models.length || audioCatalog.length || !filter || channelLabel(group.provider).toLowerCase().includes(filter)
            ? [{ ...group, models, audioCatalog }] : [];
    });

    function markInfrequent(value: string) {
        const next = new Set(infrequent);
        if (next.has(value)) next.delete(value);
        else next.add(value);
        scopedLocalStorage.setItem(preferenceKey, JSON.stringify([...next]));
        setInfrequent(next);
    }

    async function testModel(channel: ModelChannel, value: string, model: string) {
        if (activeTest.current || !testCapability) return;
        const latest = useConfigStore.getState().config;
        const current = latest.channels.find(item => item.id === channel.id);
        if (!current || modelConnectionTestSignature(current, model) !== modelConnectionTestSignature(channel, model)) {
            message.warning("模型连接已更新，请重新发起测试");
            return;
        }
        const protocol = resolveModelRequestConfig(latest, value).interfaceType;
        if (!protocol) {
            message.warning("请先在模型配置中选择接口格式");
            return;
        }
        activeTest.current = value;
        setTesting(value);
        try {
            const detail = await testChannelModelConnection(current, model, testCapability, protocol);
            record(current, model, { success: true, detail });
            message.success(detail);
        } catch (error) {
            const detail = error instanceof Error ? error.message : "模型连接测试失败";
            record(current, model, { success: false, detail });
            message.error(detail);
        } finally {
            activeTest.current = "";
            setTesting("");
        }
    }

    return <div className="settings-model-catalog">
        {kind && <div className="settings-chat-default">
            <strong>对话默认{mediaLabels[kind]}</strong>
            <span>{preferred ? externalCatalogs.flatMap(({ provider, models, status, connected }) => models
                .filter(model => encodeChannelModel(localCreationChannelId(provider), model) === preferred.model)
                .map(model => channelLabel(provider) + " · " + localCreationModelLabel(model, status.data) + (connected ? "" : "（暂不可用）")))[0]
                || (models.includes(preferred.model) ? modelDisplayName(config, preferred.model) : preferred.model) : "跟随系统设置"}</span>
            {preferred && externalCatalogs.map(({ provider, models, connected }) => {
                if (!connected) return null;
                if (mediaKind(kind) === "audio" ? provider !== "libtv" : provider === "gemini-web") return null;
                const model = models.find(name => encodeChannelModel(localCreationChannelId(provider), name) === preferred.model);
                if (!model) return null;
                return <CanvasNativeGenerationSettings key={preferred.model} provider={provider} kind={mediaKind(kind)} allowVoice={kind === "speech"}
                    settings={{ model, voice: preferred.voice, thinking: preferred.thinking, ratio: preferred.size, resolution: preferred.resolution, durationSeconds: preferred.durationSeconds, modelParams: preferred.modelParams }}
                    onChange={({ ratio, resolution, durationSeconds, modelParams, voice, thinking }) =>
                        setDefault(kind, { model: preferred.model, size: ratio, resolution, durationSeconds, modelParams, voice, thinking })} />;
            })}
            {preferred && <Button size="small" onClick={() => setDefault(kind)}>恢复自动</Button>}

        </div>}
        <SettingsModelCatalogConnection config={config} />
        {families.size > 0 && <div className="settings-model-catalog-families" role="group" aria-label="模型品牌">
            <Button shape="round" autoInsertSpace={false} aria-pressed={!activeFamilyId} onClick={() => setFamilyId("")}>全部</Button>
            {[...families.values()].map(family => <Button key={family.id} shape="round" autoInsertSpace={false} aria-pressed={activeFamilyId === family.id}
                icon={family.id.startsWith("channel/") ? undefined : <ModelLogo icon={family.id} size={15} />}
                onClick={() => setFamilyId(activeFamilyId === family.id ? "" : family.id)}>{family.label}</Button>)}
        </div>}
        <div className="settings-model-catalog-tools">
            <Button icon={<Plug size={15} aria-hidden />} onClick={() => onManage()}>管理 API 接入</Button>
            <label className="settings-model-catalog-switch"><Switch size="small" aria-label="显示不常用模型" checked={showInfrequent} onChange={setShowInfrequent} />显示不常用模型</label>
            <Select aria-label="按渠道筛选" value={activeChannelId} onChange={setChannelId} options={[{ value: "", label: "全部渠道" }, ...[...channels].map(([value, label]) => ({ value, label }))]} />
            <Input type="search" aria-label="搜索模型" placeholder="搜索模型名称或 ID" prefix={<Search size={15} aria-hidden />} value={query} onChange={event => setQuery(event.target.value)} />
        </div>
        {externalVisible.length > 0 && <div className="settings-model-catalog-results" aria-label="外部模型">
            {externalVisible.map(({ provider, status, models, connected, audioCatalog }) => <section key={provider} className="settings-model-catalog-card" aria-label={channelLabel(provider)}>
                <header>
                    <h3><ModelLogo icon={localCreationProviderIcon[provider]} />{channelLabel(provider)}</h3>
                    <small>{status.isError ? "读取失败" : status.isLoading ? "读取中…" : connected
                        ? `${models.length} 个模型可用` : `已识别 ${models.length} 个模型`}</small>
                    <Button size="small" loading={status.isFetching} onClick={() => void status.refetch()}>刷新</Button>
                    {onManageExternal && <Button size="small" onClick={() => onManageExternal(provider)}>
                        {!connected && models.length && !catalogOnly(provider, testCapability) ? "检查授权" : "查看渠道"}
                    </Button>}
                </header>
                {status.isError ? <p className="settings-model-catalog-card-note" role="alert">
                    {models.length ? "刷新失败，当前显示上次读取的模型。" : "无法读取模型目录，请重试。"}
                </p> : (!connected || !models.length) && <p className="settings-model-catalog-card-note" role="status">
                    {status.isFetching ? "正在检测官方渠道…" : catalogOnly(provider, testCapability) && audioCatalog.length ? "仅供查看，当前 Lovart 插件未开放独立音频生成" : !connected && models.length ? disconnectedCatalogDetail(provider, status.data) : status.data?.detail || (connected ? "此分类暂未同步到模型" : "请连接渠道或刷新目录")}
                </p>}
                {models.length ? <ul className="settings-external-model-list">{models.map(model => {
                    const label = localCreationModelLabel(model, status.data);
                    const value = encodeChannelModel(localCreationChannelId(provider), model);
                    const tools = status.data?.audioTools?.[model] ?? [];
                    return <li key={model}><ModelLogo size={15} icon={creationModelBrand(label) || localCreationProviderIcon[provider]} />
                        <span title={model}>{label}</span>
                        {kind && connected && model !== geminiFlowShotExplorer && <DefaultAction kind={kind} model={value}
                            active={preferred?.model === value} needsVoice={kind === "speech" && tools.includes("speech") && !tools.includes("music")} />}
                    </li>;
                })}</ul> : null}
                {audioCatalog.length > 0 && <details key={filter} open={filter ? true : undefined} className="mt-3 text-sm">
                    <summary className="cursor-pointer text-muted-foreground">{filter ? "匹配的音频模型" : "全部音频模型"}（{audioCatalog.length}）</summary>
                    <ul className="mt-2 space-y-1">{audioCatalog.map(({ model, label, roles }) =>
                        <li key={model} className="flex flex-wrap justify-between gap-x-3">
                            <span title={model}>{label}</span><span className="text-muted-foreground">{roles}</span>
                        </li>)}</ul>
                </details>}
            </section>)}
        </div>}
        {visible.length ? <div className="settings-model-catalog-results">{visible.map(({ value, channel, model, name, icon, family }) => {
            const managed = Boolean(channel.credentialRef || channel.pinned || channel.scope === "system");
            const credentialSaved = channelHasGenerationCredential(channel, model) || channel.hasApiKey;
            const receipt = currentModelConnectionReceipt(receipts, channel, model);
            const isDefault = preferred ? preferred.model === value : defaultKey && config[defaultKey] === value;
            const isInfrequent = infrequent.has(value);
            return <section key={value} className="settings-model-catalog-card" aria-label={name}>
                <header>
                    <h3><ModelLogo icon={icon || family.id} size={18} />{name}</h3>
                    <div className="settings-model-catalog-card-actions">
                        {(defaultKey || kind) && (isDefault ? <span className="settings-model-catalog-card-note">默认模型</span> : channel.enabled !== false && <Button size="small" onClick={() => { if (defaultKey) useConfigStore.getState().updateConfig(defaultKey, value); if (kind) setDefault(kind, { model: value }); }}>设为默认</Button>)}
                        <Button size="small" aria-pressed={isInfrequent} onClick={() => markInfrequent(value)}>{isInfrequent ? "恢复常用" : "标记不常用"}</Button>
                        {testCapability && <Popconfirm title="测试此模型的连接？" description="会提交一次真实生成任务，服务商可能收取费用。" okText="开始测试" cancelText="取消"
                            disabled={Boolean(testing) || channel.enabled === false} onConfirm={() => testModel(channel, value, model)}>
                            <Button size="small" icon={<FlaskConical size={14} aria-hidden />} loading={testing === value} disabled={Boolean(testing) || channel.enabled === false}>测试连接</Button>
                        </Popconfirm>}
                        <Button size="small" autoInsertSpace={false} onClick={() => onManage(channel.id, managed ? undefined : model)}>{managed ? "查看渠道" : "配置"}</Button>
                    </div>
                </header>
                <dl>
                    <div><dt>模型 ID</dt><dd>{model}</dd></div>
                    <div><dt>渠道</dt><dd>{channel.publicAlias || channel.name}</dd></div>
                    <div><dt>API Key</dt><dd>{managed ? "由渠道管理" : channelModelProfile(channel, model)?.authType === "none" ? "无需 Key" : credentialSaved ? "已保存" : "沿用渠道默认 Key"}</dd></div>
                    <div><dt>Base URL</dt><dd>{managed ? "由渠道管理" : catalogDisplayAddress(channel.baseUrl) || "由渠道配置"}</dd></div>
                </dl>
                {receipt && <p className="settings-model-catalog-test-result" role="status">{receipt.success ? "连接通过" : "连接失败"} · {receipt.detail}</p>}
            </section>;
        })}</div> : !externalVisible.length && <p role="status" className="settings-model-catalog-empty">{rows.length ? "没有匹配的模型" : "此分类暂无已配置模型"}</p>}
    </div>;
}
