import { Button, Switch } from "antd";
import { useQueries } from "@tanstack/react-query";
import { localCreationStatusOptions } from "@/hooks/use-local-creation-status";
import { externalProviderLabel, localCreationChannelId } from "@/lib/creation-channels";
import { modelChannelConfigured, modelChannelGroup, modelChannelGroups, modelChannelVisible, nativeModelChannelGroups, nativeModelProviders } from "@/lib/model-channel-display";
import { isLocalWorkspaceMode } from "@/services/workspace-mode";
import { useCreationPreferencesStore, type ModelChannelDisplayPreferences } from "@/stores/use-creation-preferences-store";
import type { AiConfig } from "@/stores/use-config-store";

export function ModelChannelDisplaySettings({ config }: { config: AiConfig }) {
    const display = useCreationPreferencesStore(state => state.preferences.modelChannels);
    const setDisplay = useCreationPreferencesStore(state => state.setModelChannelDisplay);
    const hidden = display?.hiddenChannelIds || [];
    const hideUnconfigured = display?.hideUnconfigured || false;
    const hideEmpty = display?.hideEmpty !== false;
    const style = display?.style || "split";
    const options = [
        { value: "split", title: "极简双栏", detail: "左侧切换渠道，右侧搜索模型。" },
        { value: "pills", title: "单栏胶囊", detail: "在列表上方横向切换渠道。" },
        { value: "grouped", title: "系列聚合", detail: "在同一列表中按渠道查看模型。" },
        { value: "bubbles", title: "经典气泡", detail: "使用下拉选择渠道。" },
    ] as const;
    const providers = isLocalWorkspaceMode() ? nativeModelProviders : [];
    const statuses = useQueries({ queries: providers.map(provider => localCreationStatusOptions(provider)) });
    const channels = config.channels.filter(channel => channel.enabled !== false).map(channel => ({
        id: channel.id,
        label: channel.publicAlias || channel.name,
        group: modelChannelGroup(channel),
        configured: modelChannelConfigured(channel),
        displayed: modelChannelVisible(channel, display),
    }));
    for (const [index, provider] of providers.entries()) {
        const status = statuses[index].data;
        const id = localCreationChannelId(provider);
        const configured = Boolean(status?.connected || status?.audioConnected);
        channels.push({
            id,
            label: externalProviderLabel[provider],
            group: nativeModelChannelGroups[provider],
            configured,
            displayed: !hidden.includes(id) && (!hideUnconfigured || configured),
        });
    }
    const visibleCount = channels.filter(channel => channel.displayed).length;
    const configuredCount = channels.filter(channel => channel.configured).length;
    const patch = (update: Partial<ModelChannelDisplayPreferences>) => setDisplay({ hideUnconfigured, hiddenChannelIds: hidden, hideEmpty, style, ...update });

    return <div className="model-channel-display-settings">
        <div className="account-setting-row">
            <div><h3>模型列表样式</h3><p>{options.find(option => option.value === style)?.detail}</p></div>
            <div className="model-channel-style-options" aria-label="模型列表样式">
                {options.map(option => <button type="button" key={option.value} aria-pressed={style === option.value}
                    onClick={() => patch({ style: option.value })}>{option.title}</button>)}
            </div>
        </div>
        <div className="account-setting-row">
            <div><h3>自动隐藏未配置渠道</h3><p>隐藏尚未配置连接的渠道，保留当前已选模型。</p></div>
            <Switch aria-label="自动隐藏未配置渠道" checked={hideUnconfigured}
                onChange={checked => patch({ hideUnconfigured: checked })} />
        </div>
        <div className="account-setting-row">
            <div><h3>隐藏当前无模型的空渠道</h3><p>按当前节点支持的模型类型过滤渠道。</p></div>
            <Switch aria-label="隐藏当前无模型的空渠道" checked={hideEmpty}
                onChange={checked => patch({ hideEmpty: checked })} />
        </div>
        <div className="account-setting-row model-channel-display-heading">
            <div><h3>自定义显示渠道</h3><p>已显示 {visibleCount} / {channels.length} 个渠道 · 已配置 {configuredCount}</p></div>
            <div>
                <Button onClick={() => patch({ hideUnconfigured: true, hiddenChannelIds: [] })}>仅留已配置</Button>
                <Button onClick={() => patch({ hideUnconfigured: false, hiddenChannelIds: [], hideEmpty: false })}>全部显示</Button>
                <Button onClick={() => setDisplay()}>恢复默认</Button>
            </div>
        </div>
        <div className="model-channel-display-groups">
            {modelChannelGroups.map(group => {
                const entries = channels.filter(channel => channel.group === group.id);
                if (group.id === "custom" && !entries.length) return null;
                return <section key={group.id} className="model-channel-display-group" aria-label={group.label}>
                    <h4>{group.label}</h4>
                    {entries.length ? <div className="model-channel-display-grid">
                        {entries.map(channel => {
                            const manuallyVisible = !hidden.includes(channel.id);
                            return <button type="button" key={channel.id} aria-pressed={manuallyVisible} onClick={() => patch({
                                hiddenChannelIds: manuallyVisible ? [...hidden, channel.id] : hidden.filter(id => id !== channel.id),
                            })}>
                                <span className="model-channel-display-status" data-configured={channel.configured} aria-hidden />
                                <span>{channel.label}</span>
                                <small>{channel.displayed ? "显示" : "隐藏"}</small>
                            </button>;
                        })}
                    </div> : <p className="model-channel-display-empty">暂无渠道</p>}
                </section>;
            })}
        </div>
    </div>;
}
