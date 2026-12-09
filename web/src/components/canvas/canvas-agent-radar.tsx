import type { CanvasNodeData, Position } from "@/types/canvas";
import { AgentAvatar } from "./canvas-agent-avatar";
import type { AgentNodeBounds, CanvasAgentWork } from "./canvas-agent-motion";
import "./canvas-agent-radar.css";

type Props = {
    work: readonly CanvasAgentWork[];
    nodes: ReadonlyMap<string, CanvasNodeData>;
    placeholders: ReadonlyMap<string, AgentNodeBounds>;
    revealPoint: (point: Position) => boolean;
};

export function CanvasAgentRadar({ work, nodes, placeholders, revealPoint }: Props) {
    const active = work.filter(item => item.phase && item.phase !== "done");
    if (!active.length) return null;

    return <div role="group" aria-label="剧组雷达" className="canvas-agent-radar"
        onPointerDown={event => event.stopPropagation()}>
        <span role="status" className="canvas-agent-radar-count">{active.length} 位成员工作中</span>
        <div className="canvas-agent-radar-members">
            {active.map(item => {
                const node = item.targetNodeId ? nodes.get(item.targetNodeId) : undefined;
                const target = node ?? placeholders.get(item.key);
                const title = item.title || node?.title || "任务节点";
                return <button type="button" key={item.key} disabled={!target} aria-label={`定位到 ${title}`}
                    title={`${title} · ${item.bubbleText}`}
                    onClick={() => {
                        if (!target) return;
                        revealPoint({
                            x: target.position.x + target.width / 2,
                            y: target.position.y + target.height / 2,
                        });
                    }}>
                    <AgentAvatar role={item.role} state="running" />
                </button>;
            })}
        </div>
    </div>;
}
