import { Button, Dropdown } from "antd";
import { ChevronDown, type LucideIcon, Globe } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { PublicMarketSkill } from "@/services/api/skill-market";
import type { Skill } from "@/services/api/skills";
import { isPublicMarketSkillInstalled } from "./market-copy";

export function SkillCard({ icon: Icon, name, origin, onOpen, children }: {
    icon: LucideIcon;
    name: string;
    origin: ReactNode;
    onOpen: () => void;
    children: ReactNode;
}) {
    return <article className="skill-card">
        <header>
            <Icon aria-hidden className="skill-card-symbol" strokeWidth={1.7} />
            {origin}
        </header>
        <h2><button type="button" onClick={onOpen}>{name}</button></h2>
        <div className="skill-card-actions">
            <Button size="small" onClick={onOpen}>查看详情</Button>
            {children}
        </div>
    </article>;
}

export function PublicSkillCard({ sources, installed, disabled, installing, open, install }: {
    sources: PublicMarketSkill[];
    installed: Skill[];
    disabled: boolean;
    installing: string;
    open: (item: PublicMarketSkill) => void;
    install: (item: PublicMarketSkill) => void;
}) {
    const [choice, setChoice] = useState("");
    const item = sources.find(source => source.id === choice)
        ?? sources.find(source => isPublicMarketSkillInstalled(source, installed))
        ?? sources[0];
    const isInstalled = isPublicMarketSkillInstalled(item, installed);
    const label = isInstalled ? "已安装" : "安装";
    const origin = sources.length === 1 ? <span className="skill-origin-label" title={item.source}>市场</span> : (
        <Dropdown trigger={["click"]} menu={{
            selectable: true,
            selectedKeys: [item.id],
            onClick: ({ key }) => setChoice(key),
            items: sources.map(option => ({
                key: option.id,
                label: <span className="skill-source-option">{option.source} / {option.skillId}
                    {isPublicMarketSkillInstalled(option, installed) ? " · 已安装" : ""}</span>,
            })),
        }}>
            <button type="button" className="skill-source-picker" title={item.source} aria-label={`选择${item.name}的来源，当前为${item.source}`}>
                {sources.length} 个来源<ChevronDown size={13} aria-hidden />
            </button>
        </Dropdown>
    );
    return <SkillCard name={item.name} icon={Globe} origin={origin} onOpen={() => open(item)}>
        <Button type="primary" size="small" aria-label={`${label}${item.name}`} loading={installing === item.id}
            disabled={disabled || isInstalled} onClick={() => install(item)}>{label}</Button>
    </SkillCard>;
}
