import { useCallback, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { AgentAvatar } from "@/components/canvas/canvas-agent-avatar";
import { AgentFlightOverlay } from "@/components/canvas/agent-flight-overlay";
import { collectCanvasAgentWork, type CanvasAgentWork } from "@/components/canvas/canvas-agent-motion";
import { applyCanvasLiveViewport, applyCanvasNodeDragPreview } from "@/lib/canvas/canvas-live-viewport";
import { useCanvasKeyboard } from "@/pages/canvas/use-canvas-keyboard";
import { useCanvasViewportTransition } from "@/pages/canvas/use-canvas-viewport-transition";
import type { AssistantGoalCollaborationEvent } from "@/services/api/assistant-goal-collaboration";
import { createCanvasPageUiStore } from "@/stores/canvas/use-canvas-page-ui-store";
import { CanvasNodeType, type CanvasNodeData, type Position, type ViewportTransform } from "@/types/canvas";

const node = (id: string, x: number, y: number): CanvasNodeData => ({
    id, title: id, type: CanvasNodeType.Text, position: { x, y }, width: 200, height: 108,
});
const baseNodes = [node("a", 130, 175), node("b", 1400, 210)];
const secondTask = { projectId: "goal", taskId: "parallel", agentIconKey: "visual", targetNodeId: "a" };
const presence = { projectId: "goal", taskId: "writing", agentIconKey: "writer", revision: 1 };
const first: AssistantGoalCollaborationEvent = { ...presence, type: "task.presence", targetNodeId: "a", phase: "writing", bubbleText: "先写第一份" };
const placeholder: AssistantGoalCollaborationEvent = {
    type: "goal.node_placeholder", projectId: "goal", taskId: "writing", agentId: "writing", role: "text",
    title: "即将创建的卡", dependsOn: [], revision: 1,
};

const steerEnabled = new URLSearchParams(location.search).has("steer");
const noop = () => {};

function Harness() {
    const containerRef = useRef<HTMLDivElement>(null);
    const viewportRef = useRef<ViewportTransform>({ x: 0, y: 0, k: 1 });
    const [events, setEvents] = useState<AssistantGoalCollaborationEvent[]>([]);
    const [nodes, setNodes] = useState(baseNodes);
    const [calls, setCalls] = useState<Array<{
        projectId: string; taskId: string; revision?: number; targetNodeId?: string; instruction: string; requestId: string;
    }>>([]);
    const pending = useRef<{ resolve: () => void; reject: (error: Error) => void } | null>(null);
    const [canvasEvents, setCanvasEvents] = useState<string[]>([]);
    const record = (event: string) => setCanvasEvents(previous => [...previous, event]);
    const [pageUi] = useState(createCanvasPageUiStore);
    const selectedNodeIdsRef = useRef(new Set(["a"]));
    const nodesRef = useRef(nodes);
    nodesRef.current = nodes;
    useCanvasKeyboard({
        pageUi, projectId: "fixture", enabled: steerEnabled, nodesRef, selectedNodeIdsRef, selectedConnectionId: null,
        setShortcutRequestNonce: noop, setInfoNodeId: noop, setCropNodeId: noop, setMaskEditNodeId: noop,
        setAnnotationNodeId: noop, saveCanvasProject: () => record("save"), zoomToActualSize: noop, fitCanvasContent: noop,
        fitCanvasSelection: noop, undoCanvas: noop, redoCanvas: noop, cancelSelectionBox: noop,
        copySelectedNodes: noop, pasteCopiedNodes: () => false, restoreCopiedNodesFromText: () => false,
        shouldPreferCopiedNodes: () => false, pasteSystemClipboard: () => { record("paste"); return true; },
        deleteNodes: () => record("delete"), deleteConnection: noop, deselectCanvas: () => record("deselect"),
        zoomCanvasIn: noop, zoomCanvasOut: noop, autoArrangeCanvasNodes: noop, focusMode: false,
        exitFocusMode: noop, toggleFocusMode: noop, onOpenSearch: noop, beginBatchConnection: noop,
    });
    const steer = ({ projectId, taskId, revision, targetNodeId }: CanvasAgentWork, instruction: string, requestId: string) => {
        setCalls(previous => [...previous, { projectId, taskId, revision, targetNodeId, instruction, requestId }]);
        return new Promise<void>((resolve, reject) => { pending.current = { resolve, reject }; });
    };
    const dragOffset = useRef<Position | null>(null);
    const nodesById = useMemo(() => new Map(nodes.map(item => [item.id, item])), [nodes]);
    const work = useMemo(() => collectCanvasAgentWork(events, new Map(), nodesById), [events, nodesById]);
    const viewportChange = useCallback((next: ViewportTransform) => {
        viewportRef.current = next;
        applyCanvasLiveViewport(containerRef.current, next);
    }, []);
    const { transitionViewportTo } = useCanvasViewportTransition(viewportRef, viewportChange, viewportChange);
    const revealPoint = (point: Position) => {
        const viewport = containerRef.current!;
        const { k } = viewportRef.current;
        transitionViewportTo({ x: viewport.clientWidth / 2 - point.x * k, y: viewport.clientHeight / 2 - point.y * k, k });
        return true;
    };
    const dragA = (offset: Position) => {
        dragOffset.current = offset;
        applyCanvasNodeDragPreview(containerRef.current, { ...offset, nodeIds: new Set(["a"]) });
    };
    const dropA = () => {
        const offset = dragOffset.current;
        dragOffset.current = null;
        applyCanvasNodeDragPreview(containerRef.current, null);
        if (offset) setNodes(current => current.map(item => item.id === "a" ? {
            ...item, position: { x: item.position.x + offset.x, y: item.position.y + offset.y },
        } : item));
    };

    return <div className="motion-harness" id="canvas-main" tabIndex={-1}
        onPointerDown={event => {
            if (steerEnabled && event.target instanceof Element && !event.target.closest("footer")) record("pointerdown");
        }}
        onWheel={() => { if (steerEnabled) record("wheel"); }}
        onDoubleClick={() => { if (steerEnabled) record("doubleclick"); }}>
        <ul className="workspace-project-tree-conversations">
            <li><a href="#writing"><AgentAvatar role="writer" state="running" sourceTaskId="writing" sourceProjectId="goal" />撰写</a></li>
            <li><a href="#parallel"><AgentAvatar role="visual" state="running" sourceTaskId="parallel" sourceProjectId="goal" />视觉</a></li>
        </ul>
        <div ref={containerRef} id="viewport" style={{ "--canvas-committed-scale": 1 } as React.CSSProperties}>
            <div data-canvas-world-layer><div data-canvas-world-raster-layer>
                {nodes.map(item => <div key={item.id} className="fixture-node" data-node-id={item.id}
                    style={{ transform: `translate(${item.position.x}px, ${item.position.y}px)`, width: item.width, height: item.height }}>
                    {item.title}
                </div>)}
            </div></div>
        </div>
        {work.length > 0 && <AgentFlightOverlay
            work={work} nodes={nodesById} containerRef={containerRef} viewportRef={viewportRef}
            getCanvasCenter={() => ({ x: 470, y: 160 })} revealPoint={revealPoint} onSteer={steerEnabled ? steer : undefined}
        />}
        <footer>
            <button id="dispatch" onClick={() => setEvents([first, {
                ...secondTask, type: "task.presence", phase: "writing", bubbleText: "摆好构图",
            }])}>Dispatch</button>
            <button id="queue" onClick={() => setEvents([placeholder])}>Queue</button>
            <button id="start-ghost" onClick={() => setEvents([placeholder, { ...first, targetNodeId: undefined }])}>Start draft</button>
            <button id="real" onClick={() => setEvents([{ ...first, targetNodeId: "b", phase: "layout", bubbleText: "接着整理这张" }])}>Real card</button>
            <button id="done" onClick={() => setEvents([{ ...first, targetNodeId: "b", phase: "done", bubbleText: "交付好了" }])}>Done</button>
            <button id="analysis" onClick={() => setEvents([{ ...first, taskId: "review", agentIconKey: "analysis" }])}>Review</button>
            {steerEnabled && <>
                <button id="revision" onClick={() => setEvents([{ ...first, revision: 2 }])}>New revision</button>
                <button id="cancel-task" onClick={() => setEvents([])}>Cancel task</button>
                <button id="steer-fail" onClick={() => pending.current?.reject(new Error("任务暂时无法修改"))}>Reject request</button>
                <button id="steer-success" onClick={() => pending.current?.resolve()}>Resolve request</button>
                <output id="steer-calls" hidden>{JSON.stringify(calls)}</output>
                <output id="canvas-events" hidden>{JSON.stringify(canvasEvents)}</output>
            </>}
            {[0.5, 1, 1.5].map(k => <button key={k} id={`zoom-${k * 100}`} onClick={() => viewportChange({ x: 10, y: 25, k })}>{k}</button>)}
            <button id="drag" onClick={() => dragA({ x: 44, y: 30 })}>Drag preview</button>
            <button id="drag-further" onClick={() => dragA({ x: 112, y: 70 })}>Continue drag</button>
            <button id="drop" onClick={dropA}>Drop card</button>
        </footer>
    </div>;
}
createRoot(document.getElementById("root")!).render(<Harness />);
