import { PRODUCT_NAME } from "@/lib/product-brand";
import { useState } from "react";
import { App, Button, Checkbox, Segmented } from "antd";
import { nanoid } from "nanoid";
import type { CanvasProject } from "@/stores/canvas/canvas-store-persistence";
import { CanvasNodeType } from "@/types/canvas";

export function NodeSharePanel({ canvas, initialId, close }: { canvas: CanvasProject; initialId: string; close: () => void }) {
    const { message } = App.useApp();
    const [all, setAll] = useState(false);
    const [selected, set] = useState([initialId]);
    const [busy, run] = useState(false);
    const ids = new Set(all ? canvas.nodes.map((n) => n.id) : selected);
    const sequences = new Set(canvas.nodes.filter((n) => ids.has(n.id) && n.type === CanvasNodeType.Sequence).map((n) => n.id));
    for (const edge of canvas.connections) if (sequences.has(edge.toNodeId)) ids.add(edge.fromNodeId);
    const exportCopy = async () => {
        if (busy || !ids.size) return;
        run(true);
        try {
            const { exportCanvasProjects } = await import("@/lib/canvas/canvas-export");
            const now = new Date().toISOString();
            const copy: CanvasProject = {
                id: nanoid(),
                title: canvas.title,
                createdAt: now,
                updatedAt: now,
                nodes: canvas.nodes.filter((n) => ids.has(n.id)),
                connections: canvas.connections.filter((c) => ids.has(c.fromNodeId) && ids.has(c.toNodeId)),
                chatSessions: [],
                activeChatId: null,
                directorScenes: [],
                appearance: canvas.appearance,
                backgroundMode: canvas.backgroundMode,
                viewport: canvas.viewport,
                showImageInfo: canvas.showImageInfo,
            };
            if ((await exportCanvasProjects([copy], canvas.title)) === "saved") {
                message.success("已保存分享包");
                close();
            }
        } catch (e) {
            message.error(e instanceof Error ? e.message : "分享包导出失败");
        } finally {
            run(false);
        }
    };
    return (
        <div className="flex flex-col gap-4 py-3" onKeyDown={(e) => e.stopPropagation()}>
            <Segmented options={["画布", "节点"]} value={all ? "画布" : "节点"} onChange={(v) => setAll(v === "画布")} />
            <p>生成可导入 {PRODUCT_NAME} 的本地分享包。包含所选节点和序列引用的素材，不包含聊天记录。</p>
            {!all && (
                <div className="flex max-h-60 flex-col gap-2 overflow-auto">
                    {canvas.nodes.map((n) => (
                        <Checkbox
                            key={n.id}
                            checked={ids.has(n.id)}
                            disabled={ids.has(n.id) && !selected.includes(n.id)}
                            onChange={(e) => set(e.target.checked ? [...selected, n.id] : selected.filter((id) => id !== n.id))}
                        >
                            {n.title}
                        </Checkbox>
                    ))}
                </div>
            )}
            <Button type="primary" disabled={!ids.size} loading={busy} onClick={exportCopy}>
                保存分享包 · {ids.size} 个节点
            </Button>
        </div>
    );
}
