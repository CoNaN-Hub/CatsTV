import { App } from "antd";
import { Copy } from "lucide-react";
import { useState } from "react";

import { copyFormattedDocument } from "@/lib/canvas/canvas-document-clipboard";
import { STORYBOARD_COLUMNS } from "@/lib/canvas/canvas-storyboard-columns";
import type { CanvasNodeData, StoryboardColumn, StoryboardRow } from "@/types/canvas";

import styles from "./storyboard-sheet.module.css";

function cellValue(row: StoryboardRow, column: StoryboardColumn, titles: Map<string, string>) {
    if (column === "assets") return (row.assetBindings || []).map(ref => titles.get(ref.nodeId) || "已失效").join("、");
    return String(row[column] ?? "");
}

export function storyboardClipboard(rows: StoryboardRow[], nodes: CanvasNodeData[], columns?: StoryboardColumn[]) {
    const titles = new Map(nodes.map(node => [node.id, node.title]));
    const visible = STORYBOARD_COLUMNS.filter(({ value }) =>
        columns ? columns.includes(value) : rows.some(row => cellValue(row, value, titles).trim()),
    );
    const data = [
        visible.map(col => col.value === "durationSeconds" ? "时长（秒）" : col.label),
        ...rows.map(row => visible.map(col => cellValue(row, col.value, titles))),
    ];
    const text = data.map(row => row.map(value => value.replace(/[\t\r\n]+/g, " ")).join("\t")).join("\n");
    const html = "<table>" + data.map((row, index) => {
        const tag = index === 0 ? "th" : "td";
        return "<tr>" + row.map(value => {
            const content = value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replace(/\r?\n/g, "<br>");
            return `<${tag}>${content}</${tag}>`;
        }).join("") + "</tr>";
    }).join("") + "</table>";
    return { text, html };
}

export function CopyStoryboard({ rows, nodes, columns, label = "复制分镜表" }: {
    rows: StoryboardRow[]; nodes: CanvasNodeData[]; columns?: StoryboardColumn[]; label?: string;
}) {
    const { message } = App.useApp();
    async function copy() {
        try {
            const { text, html } = storyboardClipboard(rows, nodes, columns);
            const format = await copyFormattedDocument(text, html);
            message.success(format === "plain" ? "已复制为制表符文本" : `已复制 ${rows.length} 个镜头`);
        } catch {
            message.error("复制失败，请检查剪贴板权限");
        }
    }
    return (
        <button type="button" aria-label={label} title={label} disabled={!rows.length} className={styles.tool} onClick={() => void copy()}>
            <Copy size={16} />
        </button>
    );
}

// Preserve transient empty/decimal input until the user commits a duration.
export function ShotDuration({ row, readOnly, onChange }: {
    row: StoryboardRow; readOnly: boolean; onChange: (value: number) => void;
}) {
    const [draft, setDraft] = useState<string>();
    return (
        <label className={styles.duration}>
            <input type="number" min={1} max={60} step="any" readOnly={readOnly}
                aria-label={`第 ${row.shotNumber} 镜时长（秒）`}
                value={draft ?? row.durationSeconds}
                onChange={event => setDraft(event.currentTarget.value)}
                onKeyDown={event => {
                    if (event.key === "Escape") { event.stopPropagation(); setDraft(undefined); }
                    if (event.key === "Enter") { event.stopPropagation(); event.currentTarget.blur(); }
                }}
                onBlur={() => {
                    if (draft && Number.isFinite(Number(draft))) {
                        const value = Math.max(1, Math.min(60, Number(draft)));
                        if (value !== row.durationSeconds) onChange(value);
                    }
                    setDraft(undefined);
                }}
            />
            <span>秒</span>
        </label>
    );
}

export function ShotText({ value, label, readOnly, onChange }: {
    value?: string; label: string; readOnly: boolean; onChange: (value: string) => void;
}) {
    return (
        <label className={styles.textCell} title={value ? label + "\n" + value : label}>
            <textarea
                className={styles.field}
                rows={1}
                aria-label={label}
                readOnly={readOnly}
                placeholder="—"
                value={value ?? ""}
                onChange={event => onChange(event.currentTarget.value)}
                onBlur={event => { event.currentTarget.scrollTop = 0; }}
            />
        </label>
    );
}
