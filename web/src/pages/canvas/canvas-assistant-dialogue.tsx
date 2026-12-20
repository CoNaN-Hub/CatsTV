import { Tooltip } from "antd";
import { Clapperboard, FileImage, FileText, Music2 } from "lucide-react";
import type { AssistantDeliveredNode } from "@/services/api/agent-assistant";
import type { CanvasNodeData } from "@/types/canvas";
import "./canvas-assistant-dialogue.css";

export { readableAssistantReasoning } from "./canvas-assistant-activity";
export { ThinkingStatusTicker } from "./canvas-assistant-progress";

const deliveredNodeIcons: Record<string, typeof FileText> = {
    image: FileImage, video: Clapperboard, audio: Music2,
};

export type LocateAssistantNodes = (nodeIds: string[], options?: { highlightMs: number }) => void;

export function DeliveredNodeChips({ items, nodes, onLocate }: {
    items?: AssistantDeliveredNode[];
    nodes?: CanvasNodeData[];
    onLocate: LocateAssistantNodes;
}) {
    if (!items?.length || !nodes?.length) return null;
    const realNodes = new Map(nodes.map(node => [node.id, node]));
    const seen = new Set<string>();
    const chips = items.flatMap(item => {
        const node = realNodes.get(item.nodeId);
        if (!node || seen.has(node.id)) return [];
        seen.add(node.id);
        const title = item.title?.trim() || node.title?.trim() || "画布节点";
        const Icon = deliveredNodeIcons[item.kind] || FileText;
        const snippet = item.snippet?.trim();
        return [<Tooltip key={node.id} placement="top" arrow={false} trigger={["hover", "focus"]}
            classNames={{ root: "canvas-assistant-delivery-tooltip" }} title={<>
                <strong>{title}</strong>
                {snippet ? <span>{snippet}</span> : null}
            </>}>
            <button type="button" className="canvas-assistant-delivery-chip" onClick={() => onLocate([node.id], { highlightMs: 600 })}>
                <Icon size={15} aria-hidden="true" />
                <span>{title}</span>
            </button>
        </Tooltip>];
    });
    return chips.length ? <div className="canvas-assistant-delivery-chips" role="group" aria-label="交付节点">{chips}</div> : null;
}
