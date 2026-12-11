import { useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Popover } from "antd";
import { Check, ChevronRight } from "lucide-react";
import type { CanvasTheme } from "@/lib/canvas-theme";
import { modelChannelVisible } from "@/lib/model-channel-display";
import type { DisplayModelGroup } from "@/lib/model-selection";
import { useCreationPreferencesStore } from "@/stores/use-creation-preferences-store";
import { useConfigStore, type ModelCapability } from "@/stores/use-config-store";
import "./model-provider-menu.css";

const modelLabels = { text: "文本模型", image: "图片模型", video: "视频模型", audio: "音频模型" };

export type ModelProviderGroup = { key: string; label: string; models: DisplayModelGroup[] };

export function modelMenuSurface(theme: CanvasTheme): CSSProperties {
    return {
        background: theme.canvas.background,
        color: theme.node.text,
        border: `1px solid ${theme.toolbar.border}`,
        borderRadius: 10,
        boxShadow: `0 24px 72px ${theme.spatial.shadow}`,
        padding: 6,
    };
}

export function ModelProviderMenu({ groups, current, capability, preferenceKey = capability, searchable, theme, renderOption }: {
    groups: ModelProviderGroup[];
    capability: ModelCapability;
    preferenceKey?: ModelCapability | "transcription";
    searchable?: boolean;
    current: string;
    theme: CanvasTheme;
    renderOption: (model: DisplayModelGroup) => ReactNode;
}) {
    const preferred = useCreationPreferencesStore(state => state.preferences.providers?.[preferenceKey]);
    const preferences = useCreationPreferencesStore(state => state.preferences.modelChannels);
    const channels = useConfigStore(state => state.config.channels);
    const selectedGroup = groups.find(group => group.models.some(model => model.models.includes(current)));
    const transcription = preferenceKey === "transcription";
    const layout = transcription ? "bubbles" : preferences?.style || "split";
    const candidates = transcription ? groups : groups.filter(group => {
        const channel = channels.find(item => item.id === group.key);
        return group === selectedGroup || !channel || modelChannelVisible(channel, preferences);
    });
    const visible = transcription || preferences?.hideEmpty !== false ? candidates : [
        ...candidates,
        ...channels.filter(channel => !groups.some(group => group.key === channel.id) && modelChannelVisible(channel, preferences))
            .map(channel => ({ key: channel.id, label: channel.publicAlias || channel.name, models: [] })),
    ];
    const provider = visible.find(group => group.key === preferred) ?? visible.find(group => group === selectedGroup) ?? visible[0];
    const [query, setQuery] = useState("");
    const [open, setOpen] = useState(false);
    const trigger = useRef<HTMLButtonElement>(null);
    const menu = useRef<HTMLDivElement>(null);
    const providerListId = useId();
    const closeProviders = () => {
        setOpen(false);
        trigger.current?.focus();
    };
    const chooseProvider = (key: string) => {
        useCreationPreferencesStore.getState().rememberModelProvider(preferenceKey, key);
        setQuery("");
        if (layout === "bubbles") closeProviders();
    };
    const filterModels = (group: ModelProviderGroup) => {
        const filter = query.trim().toLowerCase();
        return group.models.filter(model => !filter || [model.label, ...model.models].some(value => value.toLowerCase().includes(filter)));
    };
    const sections = layout === "grouped" ? visible : provider ? [provider] : [];
    const hasModel = sections.some(group => filterModels(group).length > 0);
    return (
        <div role="dialog" aria-label={`选择${modelLabels[capability]}`} data-canvas-settings-popover className="provider-model-menu" data-layout={layout}
            style={{ "--provider-model-active": theme.toolbar.activeBg, "--provider-model-border": theme.toolbar.border } as CSSProperties}>
            {layout === "bubbles" && provider && <Popover trigger="click" open={open} onOpenChange={setOpen} arrow={false} destroyOnHidden
                placement={window.innerWidth < 520 ? "bottomRight" : "rightTop"}
                getPopupContainer={element => element.parentElement!}
                styles={{ container: modelMenuSurface(theme) }}
                afterOpenChange={visible => { if (visible) menu.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus(); }}
                content={
                    <div role="menu" aria-label="供应商" id={providerListId} ref={menu} className="model-provider-options"
                        onKeyDown={event => {
                            event.stopPropagation();
                            if (event.key === "Escape" || event.key === "ArrowLeft") {
                                event.preventDefault();
                                closeProviders();
                            } else if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
                                event.preventDefault();
                                const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
                                const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
                                const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
                                buttons[next]?.focus();
                            }
                        }}>
                        {visible.map(group => (
                            <button type="button" key={group.key} role="menuitemradio" aria-checked={group.key === provider.key}
                                className="provider-model-menu-row" onClick={() => chooseProvider(group.key)}>
                                <span className="truncate">{group.label}</span>
                                {group.key === provider.key && <Check aria-hidden="true" />}
                            </button>
                        ))}
                    </div>
                }>
                <button type="button" ref={trigger} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? providerListId : undefined}
                    className="provider-model-menu-row model-provider-trigger" onKeyDown={event => {
                        if (event.key === "ArrowRight") { event.preventDefault(); setOpen(true); }
                    }}>
                    <span className="shrink-0" style={{ color: theme.node.muted }}>默认供应商</span>
                    <span className="ml-auto truncate">{provider.label}</span><ChevronRight aria-hidden="true" />
                </button>
            </Popover>}
            {(layout === "split" || layout === "pills") && visible.length > 1 &&
                <div className="provider-model-rail" role="group" aria-label="渠道">
                    {visible.map(group => <button type="button" key={group.key} className="provider-model-menu-row"
                        aria-pressed={provider?.key === group.key} onClick={() => chooseProvider(group.key)}>{group.label}</button>)}
                </div>}
            <div className="provider-model-list">
                {(searchable || layout !== "bubbles") && <input type="search" aria-label="搜索模型" placeholder="搜索模型"
                    className="provider-model-search" value={query} onChange={event => setQuery(event.target.value)} />}
                <div role="listbox" aria-label={`${provider?.label || ""} ${modelLabels[capability]}`} className="provider-model-options">
                    {sections.map(group => {
                        const models = filterModels(group);
                        return layout === "grouped" ? <div role="group" aria-label={group.label} key={group.key}>
                            <div className="provider-model-group-label">{group.label}</div>
                            {models.map(renderOption)}
                            {!models.length && !query && <div className="provider-model-group-label">此渠道暂无模型</div>}
                        </div> : models.map(renderOption);
                    })}
                    {!hasModel && <span role="status" className="px-2 py-1" style={{ color: theme.node.muted }}>
                        {query ? "没有匹配的模型" : "此渠道暂无模型"}
                    </span>}
                </div>
            </div>
        </div>
    );
}
