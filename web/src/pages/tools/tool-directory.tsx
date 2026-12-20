import { useState } from "react";
import { Button, Dropdown, Input, Popover } from "antd";
import { ChevronDown, Cpu, Plug, Search, Star, type LucideIcon } from "lucide-react";

import { externalProviderLabel } from "@/lib/creation-channels";
import { channelOptions, useToolChannelStatus } from "@/services/tool-generation/tool-channels";
import { Tooltip } from "@/components/ui/base/tooltip";
import { atelierGroups as groups } from "./atelier/catalog";
import { groupTools } from "./tool-groups";
import { localModelNames, toolLocalModels } from "./tool-local-models";
import type { ToolSource } from "./tools-ai-contract";
import "./tool-directory.css";

type Entry = {
    id: string;
    title: string;
    description: string;
    kinds: readonly ToolSource["kind"][];
    icon: LucideIcon;
    group: (typeof groups)[number]["id"];
};
const favoriteKey = "catstv:tools:favorites";

function readFavorites(): string[] {
    try {
        const value: unknown = JSON.parse(localStorage.getItem(favoriteKey) || "[]");
        return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
    } catch {
        return [];
    }
}

function directoryItems(entries: Entry[], favorites: string[]) {
    const media = { image: "图片", video: "视频", audio: "音频" };
    return groupTools(entries).map(item => {
        const models = [...new Set(item.modes.flatMap(mode => toolLocalModels(mode.id).map(model => localModelNames[model.id])))];
        const keywords = [
            item.title, item.description, ...(item.favoriteIds.includes("atelier:image-matte") ? ["抠图去背"] : []), ...(models.length ? ["本地模型", ...models] : []),
            ...item.modes.flatMap(mode => [mode.title, mode.description, ...mode.kinds.map(kind => media[kind])]),
        ].join(" ").toLowerCase();
        return { ...item, models, keywords, starred: item.favoriteIds.some(id => favorites.includes(id)) };
    });
}

type Item = ReturnType<typeof directoryItems>[number];

function ToolCard({ item, open, toggle }: { item: Item; open: (id: string) => void; toggle: () => void }) {
    const { icon: Icon, models, modes, starred, title } = item;
    const grouped = modes.length > 1;
    const button = <button className="tools-card-open" type="button" onClick={grouped ? undefined : () => open(item.id)}
        aria-label={title} aria-haspopup={grouped ? "menu" : undefined}
        aria-description={models.length ? `本地模型 ${models.join("、")}` : undefined}>
        <span className="tools-card-meta">
            <Icon className="tools-card-icon" strokeWidth={1.7} aria-hidden="true" />
            {models.length ? <span className="tools-card-model" title={models.join("、")}><Cpu size={12} aria-hidden="true" />本地模型</span> : null}
        </span>
        <span className="tools-card-heading">
            <strong>{title}</strong>
            {grouped && <span>{modes.length} 种方式<ChevronDown size={13} aria-hidden /></span>}
        </span>
        <span className="tools-card-description">{item.description}</span>
    </button>;
    return <article className="tools-card" data-tool-id={item.id}>
        {grouped ? <Dropdown trigger={["click"]} placement="bottomLeft" autoFocus
            menu={{
                onClick: ({ key }) => open(key),
                items: modes.map(mode => ({
                    key: mode.id, icon: <mode.icon size={17} aria-hidden />,
                    label: <span data-tool-mode={mode.id} className="tools-mode-option">
                        <strong>{mode.title}</strong><span>{mode.description}</span>
                    </span>,
                })),
            }}>{button}</Dropdown> : button}
        <Tooltip title={starred ? "取消常用" : "设为常用"}>
            <button className="tools-card-favorite" type="button" aria-label={`${title} · 常用`} aria-pressed={starred} onClick={toggle}>
                <Star aria-hidden="true" />
            </button>
        </Tooltip>
    </article>;
}

function ToolChannelStatus() {
    const channels = useToolChannelStatus();
    return <div className="tools-channel-status">
        <div><strong>工具模型渠道</strong>
            <Button type="text" size="small" onClick={() => channels.forEach(({ query }) => void query.refetch())}>重新检测</Button>
        </div>
        <small>各工具只列出已连接、支持当前输入和操作的模型。</small>
        {channels.map(({ provider, query }) => {
            const status = query.data;
            const text = channelOptions(provider, "text", status);
            const image = channelOptions(provider, "image", status);
            const video = channelOptions(provider, "video", status);
            const counts = [
                text.length && `文本 ${text.length}`, text.some(item => item.maxImages) && "可看图",
                image.length && `绘图 ${image.length}`, image.some(item => item.maxImages) && "可改图",
                video.length && `视频 ${video.length}`,
            ].filter(Boolean).join(" · ");
            return <section key={provider}>
                <div><strong>{externalProviderLabel[provider]}</strong>
                    {query.isError ? "检测失败" : status?.connected ? "已连接" : query.isFetching ? "检测中…" : "未连接"}</div>
                <small>{query.isError ? "暂时无法确认连接，请重新检测" : counts || status?.detail}</small>
            </section>;
        })}
    </div>;
}

export function ToolDirectory({ entries, source, open, category, setCategory, query, setQuery }: {
    entries: Entry[]; source?: ToolSource; open: (id: string) => void;
    category: string; setCategory: (category: string) => void; query: string; setQuery: (query: string) => void;
}) {
    const [favorites, setFavorites] = useState(readFavorites);
    const toggle = ({ favoriteIds, id, starred }: Item) => {
        const next = starred ? favorites.filter(value => !favoriteIds.includes(value)) : [...favorites, id];
        setFavorites(next);
        try { localStorage.setItem(favoriteKey, JSON.stringify(next)); } catch { /* In-memory favorites still work. */ }
    };

    const items = directoryItems(entries, favorites);
    const term = query.trim().toLowerCase();
    const sections = groups.map(({ id, title }) => {
        const available = items.filter(item => item.group === id);
        const matches = available.filter(item => item.keywords.includes(term)).sort((a, b) => Number(b.starred) - Number(a.starred));
        return { id, title, count: available.length, matches };
    }).filter(section => section.count);
    const visible = sections.filter(({ id, matches }) => matches.length && (category === "all" || category === id));
    const categories = [{ id: "all", title: "全部", count: items.length }, ...sections];

    return <>
        <h1 className="sr-only">工具</h1>
        <div className="tools-filter-row">
            <div className="tools-categories" role="group" aria-label="工具分类">
                {categories.map(({ id, title, count }) => <button type="button" data-tool-group={id} key={id}
                    aria-pressed={category === id} onClick={() => setCategory(id)}>
                    {title}<span className="tools-group-count">{count}</span>
                </button>)}
            </div>
            <div className="tools-directory-actions">
                <Popover trigger="click" placement="bottomRight" destroyOnHidden content={<ToolChannelStatus />}>
                    <Button type="text" icon={<Plug size={16} />}>模型渠道</Button>
                </Popover>
                <Input allowClear prefix={<Search aria-hidden="true" />} aria-label="搜索工具" placeholder="搜索工具或模型" value={query} onChange={event => setQuery(event.target.value)} />
            </div>
        </div>
        {source ? <p className="tools-input-context">来自画布 <span>{source.name}</span></p> : null}
        {visible.map(({ id, title, matches }) => <section className="tools-atelier-group" data-tool-group={id} key={id} aria-label={title}>
            <header className="tools-group-header">
                <h2>{title}</h2>
                {term && <span className="tools-group-count">{matches.length} 项匹配</span>}
            </header>
            <div className="tools-catalog">
                {matches.map(item => <ToolCard key={item.id} item={item} open={open} toggle={() => toggle(item)} />)}
            </div>
        </section>)}
        {!visible.length && <p className="tools-empty-state" role="status">没有找到匹配的工具。</p>}
    </>;
}
