import { Tooltip } from "antd";
import { Clapperboard, FileImage, FileText, Music2, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";

import { AssistantReasoning } from "@/components/ai/message-reasoning";
import { AgentAvatar } from "@/components/canvas/canvas-agent-avatar";
import type { AssistantDeliveredNode, AssistantReasoningSegment } from "@/services/api/agent-assistant";
import type { GoalTaskRole } from "@/services/api/assistant-goal-team";
import type { CanvasNodeData } from "@/types/canvas";
import "./canvas-assistant-dialogue.css";

const THINKING_PHRASES = ["整理思路…", "梳理想法…", "推敲细节…", "深入拆解…", "规划中…"];
const PHRASE_DURATION = 1800;

export function readableAssistantReasoning(segments: AssistantReasoningSegment[]) {
    return segments.filter(segment => segment && (segment.status === "done" || segment.status === "streaming") &&
        typeof segment.text === "string" && segment.text.trim());
}

export function ThinkingStatusTicker({ segments, open, onOpenChange }: {
    segments: AssistantReasoningSegment[];
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const [elapsed, setElapsed] = useState(0);
    useEffect(() => {
        const startedAt = performance.now();
        const timer = window.setInterval(() => setElapsed(performance.now() - startedAt), 100);
        return () => window.clearInterval(timer);
    }, []);
    const active = Math.floor(elapsed / PHRASE_DURATION) % THINKING_PHRASES.length;
    const readable = readableAssistantReasoning(segments);

    const caption = <span className="canvas-assistant-thinking-caption">
        <span className="canvas-assistant-thinking-phrases" aria-hidden="true">
            {THINKING_PHRASES.map((phrase, index) => <span key={phrase} data-thinking-phrase data-current={index === active}>{phrase}</span>)}
        </span>
        <span className="canvas-assistant-thinking-time" aria-hidden="true">({Math.floor(elapsed / 1000)}s)</span>
    </span>;

    return <div className="canvas-assistant-thinking">
        <div className="canvas-assistant-thinking-status" role="status" aria-label="助手正在思考">
            <Sparkles size={15} aria-hidden="true" />
            {caption}
        </div>
        <AssistantReasoning segments={readable} open={open} onOpenChange={onOpenChange} />
    </div>;
}

export type DispatchTaskLabel = { title: string; role: GoalTaskRole };

export function GoalDispatchOpening({ task, children }: { task?: DispatchTaskLabel; children: React.ReactNode }) {
    return <div className="canvas-assistant-dispatch-opening">
        {task ? <div className="canvas-assistant-dispatch-task">
            <AgentAvatar role={task.role} state="idle" />
            <span>{task.title}</span>
        </div> : null}
        {children}
    </div>;
}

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
