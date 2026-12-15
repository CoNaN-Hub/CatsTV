import { Check, Download, FileText, Pencil, Plus, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Skill } from "@/services/api/skills";

export function CanvasAssistantSkillsPicker({ skills, selectedIds, commandQuery, loading, error, readOnly, onChoose, onEdit, onCreate, onInstall, onRetry, onClose }: {
    skills: Skill[];
    selectedIds: ReadonlySet<string>;
    commandQuery: string | undefined;
    loading: boolean;
    error: string;
    readOnly: boolean;
    onChoose: (skill: Skill) => void;
    onEdit: (id: string) => void;
    onCreate: () => void;
    onInstall: () => void;
    onRetry: () => void;
    onClose: () => void;
}) {
    const root = useRef<HTMLDivElement>(null);
    const [search, setSearch] = useState("");
    const query = (commandQuery ?? search).trim().toLowerCase();
    const matches = skills.filter(skill => skill.skillName.toLowerCase().includes(query));
    useEffect(() => {
        const handleOutside = (event: PointerEvent) => {
            const element = event.target instanceof Element ? event.target : null;
            const anchor = root.current?.parentElement;
            if (element?.closest(commandQuery === undefined ? "[data-assistant-skill-trigger]" : ".canvas-assistant-input, [data-assistant-skill-trigger]") && anchor?.contains(element)) return;
            if (element && !root.current?.contains(element)) onClose();
        };
        const handleEscape = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || !root.current?.parentElement) return;
            if (event.target instanceof Node && root.current.contains(event.target)) root.current.parentElement.querySelector<HTMLButtonElement>("[data-assistant-skill-trigger]")?.focus();
            event.stopPropagation();
            onClose();
        };
        document.addEventListener("pointerdown", handleOutside);
        document.addEventListener("keydown", handleEscape, true);
        return () => {
            document.removeEventListener("pointerdown", handleOutside);
            document.removeEventListener("keydown", handleEscape, true);
        };
    }, [commandQuery, onClose]);

    return <div className="canvas-assistant-skill-menu" ref={root} role="dialog" aria-label="选择技能包">
        {commandQuery === undefined && <label className="canvas-assistant-skill-search">
            <Search size={15} aria-hidden /><input type="search" value={search} aria-label="筛选已安装技能" placeholder="筛选已安装技能…" onChange={event => setSearch(event.target.value)} />
        </label>}
        <div className="canvas-assistant-skill-results" aria-label="已安装技能">
            {loading ? <p role="status">正在读取技能…</p> : error ? <>
                <p role="status">{error}</p><button type="button" onClick={onRetry}>重新读取</button>
            </> : matches.length ? matches.map(skill => <div key={skill.skillId} className="canvas-assistant-skill-option">
                <button type="button" aria-pressed={selectedIds.has(skill.skillId)}
                    aria-label={`${skill.skillName} · ${skill.version}`} title={`${skill.skillName} · ${skill.version}`} onClick={() => onChoose(skill)}>
                    <FileText size={15} aria-hidden /><span>{skill.skillName}</span>{selectedIds.has(skill.skillId) && <Check size={15} aria-hidden />}
                </button>
                {skill.isOwner && ["markdown", "zip"].includes(skill.sourceType) && <button className="canvas-assistant-skill-edit" type="button" disabled={readOnly}
                    title="编辑技能包" aria-label={`编辑 ${skill.skillName} 的技能包`} onClick={() => onEdit(skill.skillId)}><Pencil size={13} aria-hidden /></button>}
            </div>) : <p role="status">{query ? "没有匹配的技能。" : "还没有已安装的技能。"}</p>}
        </div>
        <div className="canvas-assistant-skill-footer">
            <button type="button" disabled={readOnly} onClick={onCreate}><Plus size={15} aria-hidden />做成技能</button>
            <button type="button" disabled={readOnly} onClick={onInstall}><Download size={14} aria-hidden />安装技能</button>
        </div>
    </div>;
}
