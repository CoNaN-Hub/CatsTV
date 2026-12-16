import { AssistantWaitNotice } from "./assistant-wait-notice";
import { Tooltip } from "antd";
import { ChevronDown, Clapperboard, Clock3, FileImage, FileText, Music2, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";

import { activityDuration, readableAssistantReasoning, recordedModelSteps, type AssistantActivity } from "./canvas-assistant-activity";
import type { AssistantDeliveredNode, AssistantReasoningSegment, AssistantTurn } from "@/services/api/agent-assistant";
import type { CanvasNodeData } from "@/types/canvas";
import "./canvas-assistant-dialogue.css";

export { readableAssistantReasoning };

function ActivityTimer({ startedAt }: { startedAt: number }) {
    const [now, setNow] = useState(Date.now);
    useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), 500);
        return () => window.clearInterval(timer);
    }, []);
    return <span className="canvas-assistant-thinking-time" aria-hidden="true">{activityDuration(now - startedAt)}</span>;
}

/** Current and settled turns share one disclosure, including the user's open/closed choice. */
export function ThinkingStatusTicker({ activity, turn, segments, open, onOpenChange }: {
    activity?: AssistantActivity;
    turn?: AssistantTurn;
    segments: AssistantReasoningSegment[];
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const readable = readableAssistantReasoning(segments);
    const steps = activity?.steps || recordedModelSteps(turn?.metrics);
    const elapsed = turn?.metrics?.totalMs;
    const timed = elapsed !== undefined && Number.isFinite(elapsed) && elapsed >= 0;
    const expandable = Boolean(readable.length || steps.length > (turn ? 0 : 1));
    if (turn && !timed && !expandable) return null;
    const settled = turn?.cancelled ? "已停止" : turn?.error ? "本轮未完成" :
        turn?.clarification ? "等待确认" : "本轮处理结束";
    const label = turn ? (timed ? settled : "处理过程") : steps.at(-1)?.label || "正在等待模型响应";
    const caption = <>
        {turn ? <Clock3 size={14} aria-hidden="true" /> : <Sparkles size={15} aria-hidden="true" />}
        <span className="canvas-assistant-thinking-label" key={label}>{label}</span>
        {turn ? timed && <span className="canvas-assistant-thinking-time">用时 {elapsed < 1000 ? "不到 1 秒" : activityDuration(elapsed)}</span> :
            activity && <ActivityTimer startedAt={activity.startedAt} />}
        {expandable && <ChevronDown size={14} aria-hidden="true" />}
    </>;

    return <div className="canvas-assistant-thinking" data-live={!turn} data-testid={readable.length ? "assistant-reasoning" : "assistant-activity"}>
        <div role={turn ? undefined : "status"} aria-label={turn ? undefined : "助手正在思考"}>
            {expandable ? <button type="button" className="canvas-assistant-thinking-status" aria-expanded={open}
                onClick={() => onOpenChange(!open)}>{caption}</button> :
                <div className="canvas-assistant-thinking-status">{caption}</div>}
        </div>
        {!turn && activity && <AssistantWaitNotice key={activity.startedAt} activity={activity} />}
        {open && expandable ? <div className="canvas-assistant-thinking-details">
            {steps.length ? <ol aria-label="处理记录">
                {steps.map(({ label, elapsedMs }, index) => {
                    const end = steps[index + 1]?.elapsedMs ?? (timed ? elapsed : undefined);
                    const duration = end === undefined ? 0 : end - elapsedMs;
                    return <li key={index}>
                        <span>{label}</span>
                        {duration >= 1000 && <span className="canvas-assistant-thinking-time">{activityDuration(duration)}</span>}
                    </li>;
                })}
            </ol> : null}
            {readable.map(segment => <p key={segment.id}>{segment.text}</p>)}
        </div> : null}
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
