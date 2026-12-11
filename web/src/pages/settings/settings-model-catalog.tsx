import { App, Button, Input, Popconfirm, Select, Switch } from "antd";
import { Box, FlaskConical, Image, MessageSquare, Mic, Music, Plug, Search, Video } from "lucide-react";
import { useQueries } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";

import { ModelLogo } from "@/components/model-logo";
import { localCreationStatusOptions } from "@/hooks/use-local-creation-status";
import { creationModelBrand, externalProviderLabel, localCreationConnected, localCreationModelLabel, localCreationModels, localCreationProviderIcon, localCreationProvidersByKind } from "@/lib/creation-channels";
import type { LocalCreationProvider } from "@/services/api/local-creation";
import { isLocalWorkspaceMode } from "@/services/workspace-mode";
import { audioSpeechKind } from "@/lib/audio-generation";
import { testChannelModelConnection } from "@/lib/model-connection-test";
import { scopedLocalStorage } from "@/lib/user-scope";
import { channelHasGenerationCredential, channelModelProfile, modelDisplayName, modelOptionName, resolveModelChannel, resolveModelRequestConfig, selectableModelsByCapability, useConfigStore, type AiConfig, type ModelCapability, type ModelChannel } from "@/stores/use-config-store";
import { currentModelConnectionReceipt, modelConnectionTestSignature, useModelConnectionTests } from "@/stores/use-model-connection-tests";
import { catalogDisplayAddress } from "./settings-model-catalog-config";
import { SettingsModelCatalogConnection } from "./settings-model-catalog-connection";
import "./settings-model-catalog.css";

export const modelCatalogSections = [
    { id: "text", label: "对话", icon: MessageSquare },
    { id: "image", label: "绘画", icon: Image },
    { id: "video", label: "视频", icon: Video },
    { id: "3d", label: "3D", icon: Box },
    { id: "music", label: "音乐", icon: Music },
    { id: "audio", label: "语音", icon: Mic },
] as const;

export type ModelCatalogSection = typeof modelCatalogSections[number]["id"];

export function modelCatalogs(config: AiConfig): Record<ModelCatalogSection, string[]> {
    const audio = selectableModelsByCapability(config, "audio");
    const music = audio.filter(value => ["minimax-music", "lyria"].includes(audioSpeechKind(value)));
    return {
        text: selectableModelsByCapability(config, "text"),
        image: selectableModelsByCapability(config, "image"),
        video: selectableModelsByCapability(config, "video"),
        "3d": [],
        music,
        audio: audio.filter(value => !music.includes(value)),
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

const defaultKeys = { text: "textModel", image: "imageModel", video: "videoModel", audio: "audioModel" } as const;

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
    return section === "music" ? "audio" : section;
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
    const providers = testCapability && isLocalWorkspaceMode()
        ? localCreationProvidersByKind[testCapability].filter(provider => section !== "audio" || provider !== "google-flow") : [];
    const statuses = useQueries({ queries: providers.map(provider => localCreationStatusOptions(provider)) });
    const externalCatalogs = providers.flatMap((provider, index) => {
        if (!testCapability) return [];
        const status = statuses[index];
        const models = localCreationModels(status.data, testCapability).filter(model => {
            if (section !== "music" && section !== "audio") return true;
            if (provider === "google-flow") return section === "music";
            const tools = status.data?.audioTools?.[model] ?? [];
            if (section === "music") return tools.includes("music");
            return !tools.length || tools.some(tool => tool === "speech" || tool === "soundEffect" || tool === "voiceDesign");
        });
        return [{ provider, status, models, connected: localCreationConnected(status.data, provider, testCapability) }];
    });
    const channels = new Map(rows.map(({ channel }) => [channel.id, channel.publicAlias || channel.name]));
    externalCatalogs.forEach(({ provider }) => channels.set(`local-${provider}`, externalProviderLabel[provider]));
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
        const models = group.models.filter(model => !filter || [model, localCreationModelLabel(model, group.status.data), externalProviderLabel[group.provider]].some(
            text => text.toLowerCase().includes(filter),
        ));
        return models.length || !filter ? [{ ...group, models }] : [];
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
            {externalVisible.map(({ provider, status, models, connected }) => <section key={provider} className="settings-model-catalog-card" aria-label={externalProviderLabel[provider]}>
                <header>
                    <h3><ModelLogo icon={localCreationProviderIcon[provider]} />{externalProviderLabel[provider]}</h3>
                    <Button size="small" onClick={() => onManageExternal?.(provider)}>查看渠道</Button>
                </header>
                {!connected && <p className="settings-model-catalog-card-note">{status.isFetching ? "正在检测官方渠道…" : "等待连接官方账号"}</p>}
                {models.length ? <ul className="settings-external-model-list">{models.map(model => {
                    const label = localCreationModelLabel(model, status.data);
                    return <li key={model}><ModelLogo size={15} icon={creationModelBrand(label) || localCreationProviderIcon[provider]} />
                        <span>{label}</span>{label !== model && <small>{model}</small>}</li>;
                })}</ul> : connected ? <p role="status" className="settings-model-catalog-card-note">{status.isFetching ? "正在刷新模型…" : "此分类暂未同步到模型"}</p> : null}
            </section>)}
        </div>}
        {visible.length ? <div className="settings-model-catalog-results">{visible.map(({ value, channel, model, name, icon, family }) => {
            const managed = Boolean(channel.credentialRef || channel.pinned || channel.scope === "system");
            const credentialSaved = channelHasGenerationCredential(channel, model) || channel.hasApiKey;
            const receipt = currentModelConnectionReceipt(receipts, channel, model);
            const isDefault = defaultKey && config[defaultKey] === value;
            const isInfrequent = infrequent.has(value);
            return <section key={value} className="settings-model-catalog-card" aria-label={name}>
                <header>
                    <h3><ModelLogo icon={icon || family.id} size={18} />{name}</h3>
                    <div className="settings-model-catalog-card-actions">
                        {defaultKey && (isDefault ? <span className="settings-model-catalog-card-note">默认模型</span> : channel.enabled !== false && <Button size="small" onClick={() => useConfigStore.getState().updateConfig(defaultKey, value)}>设为默认</Button>)}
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
