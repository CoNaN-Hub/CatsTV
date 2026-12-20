import { useCallback, useRef, useState, type SetStateAction } from "react";
import { App } from "antd";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { applyCanvasLiveViewport, applyCanvasNodeDragPreview } from "@/lib/canvas/canvas-live-viewport";
import { CanvasAssistantNodeGeneration } from "@/pages/canvas/canvas-assistant-node-generation";
import { ThinkingStatusTicker } from "@/pages/canvas/canvas-assistant-progress";
import { CanvasCrewProvider } from "@/pages/canvas/canvas-crew-provider";
import { useCanvasNativeNodeGeneration } from "@/pages/canvas/use-canvas-native-node-generation";
import { NativeChatDrafts, nativeTurnNodes } from "@/pages/chat/chat-native-drafts";
import { useCanvasViewportController } from "@/pages/canvas/use-canvas-viewport-controller";
import { createCanvasPageUiStore } from "@/stores/canvas/use-canvas-page-ui-store";
import type { CanvasAssistantController } from "@/pages/canvas/use-canvas-assistant";
import type { useCanvasViewportState } from "@/pages/canvas/use-canvas-viewport-state";
import { configureApiRuntime } from "@/services/api/request";
import { useCanvasBehaviorStore } from "@/stores/canvas/use-canvas-behavior-store";
import type { AssistantTurn } from "@/services/api/agent-assistant";
import type { CanvasNodeData } from "@/types/canvas";
import "@/pages/canvas/canvas-assistant-dialogue.css";

configureApiRuntime(location.origin + "/api", "test");
const query = new QueryClient();
const positions = [
    { id: "image", type: "image", title: "关键画面", position: { x: 40, y: 120 }, width: 200, height: 118 },
    { id: "sound", type: "audio", title: "配乐", position: { x: 350, y: 120 }, width: 245, height: 100 },
    { id: "video", type: "video", title: "视频", position: { x: 180, y: 320 }, width: 300, height: 170 },
] as CanvasNodeData[];
const startedAt = Date.now();
const turn = { turnId: "task", agentMode: "super", reply: "草稿已写入", nativeMedia: { video: { model: "local-lovart::@default" } },
    change: { createdNodeIds: ["video"] }, metrics: { totalMs: 2000 } } as AssistantTurn;
const stages = ["standby", "read", "parallel", "draft", "submit", "pending", "fail", "done", "other", "empty", "first", "second", "stop", "settled", "channel"] as const;
const pageUi = createCanvasPageUiStore();
const size = { width: 700, height: 590 };

// This case exercises the application's real confirmation and delivery hook.
// Only the broker and resource endpoints are replaced by the browser test.
function ChannelDraft({ initial, onNodes }: { initial: CanvasNodeData[]; onNodes: (nodes: CanvasNodeData[]) => void }) {
    const nodesRef = useRef(initial);
    const setNodes = useCallback((update: SetStateAction<CanvasNodeData[]>) => {
        nodesRef.current = typeof update === "function" ? update(nodesRef.current) : update;
        onNodes(nodesRef.current);
    }, [onNodes]);
    const generation = useCanvasNativeNodeGeneration({ enabled: true, canvasId: "scene", nodesRef, setNodes });
    const video = initial.find(node => node.id === "video")!;
    return <>
        <NativeChatDrafts latest disabled={false} generation={generation} canvasId="scene" turn={turn}
            drafts={nativeTurnNodes("scene", turn, initial)} onLocate={() => {}}/>
        <output data-testid="delivered">{video.metadata?.storageKey}</output>
    </>;
}

function Harness() {
    const [step, change] = useState<typeof stages[number]>("standby");
    const [open, expand] = useState(false);
    const [clicked, setClicked] = useState(false);
    const [channelNodes, setChannelNodes] = useState<CanvasNodeData[]>(() => positions.map(node => node.id !== "video"
        ? node : { ...node, metadata: { prompt: "猫咪乘纸飞机飞过云海" } }));
    const containerRef = useRef<HTMLDivElement>(null);
    const [viewport, setViewport] = useState({ x: 0, y: 0, k: 1 });
    const viewportRef = useRef(viewport);
    const viewportState = { containerRef, viewportRef, viewport, setViewport, size } as ReturnType<typeof useCanvasViewportState>;
    const writing = step === "empty" || step === "first" || step === "second";
    const nodes = step === "channel" ? channelNodes : writing || step === "settled" ? positions.slice(0, step === "empty" ? 0 : step === "first" ? 1 : 2).map((node, i) => ({
        ...node, position: { x: i ? 920 : -190, y: 100 },
    })) : positions.map(node => node.id !== "video" ? node : { ...node, metadata: {
        prompt: "猫咪乘纸飞机飞过云海",
        nativeCreation: step === "draft" ? undefined : { id: "r1", provider: "lovart", assistantTurnId: "task", kind: "video",
            sourceMedia: "", startedAt, state: step === "done" ? "completed" : step === "fail" ? "failed" : step === "submit" ? "submitting" : "pending" },
        ...(step === "done" && { storageKey: "resource:movie", status: "success", externalCreation: { provider: "lovart", runId: "r1" } }),
    } }) as CanvasNodeData[];
    const { focusNodesInView } = useCanvasViewportController({ ...viewportState, projectId: "scene", pageUi,
        nodesRef: { current: nodes }, selectedNodeIdsRef: useRef(new Set<string>()), setVirtualizationViewport: () => {} });
    const live = step === "read" || step === "parallel" || writing;
    const idle = step === "other" || step === "standby" || step === "stop";
    const assistant = {
        canvasId: "scene", sessionId: step === "other" ? "two" : "one", pendingAgentMode: "super",
        streaming: live, activeTurnId: live ? turn.turnId : undefined, turnStatus: {}, handledProposals: new Set(),
        turns: live || idle ? [] : step === "settled"
            ? [{ ...turn, nativeMedia: undefined, change: { createdNodeIds: nodes.map(node => node.id) } }] : [turn],
        pendingSelectedNodeIds: ["image"], pendingAttachments: [],
        activity: live ? { startedAt, steps: [{ label: "已创建画布节点", completed: true, kind: "write", elapsedMs: 0 },
            { label: "整理需求", state: "thinking", elapsedMs: 5 }],
            canvas: writing && nodes.length ? { canvasId: "scene", revision: nodes.length, nodeIds: nodes.map(n => n.id) } : undefined } : undefined,
        goalTeam: step === "parallel" ? { status: "running", tasks: [
            { id: "1", role: "writer", status: "completed", title: "整理分镜" },
            { id: "2", role: "visual", status: "running", title: "正在制作关键画面", media: { nodeId: "image" } },
            { id: "3", role: "sound", status: "running", title: "编排起飞段落", media: { nodeId: "sound" } },
        ] } : undefined,
    } as unknown as CanvasAssistantController;
    return <CanvasCrewProvider enabled local editable assistant={assistant} connections={[]} nodes={nodes}
        nodeById={new Map(nodes.map(n => [n.id,n]))} projects={[]} runningProposalIds={new Set()}>
        <nav>
            {stages.map(s => <button key={s} onClick={() => change(s)}>{s}</button>)}
            <button onClick={() => {
                viewportRef.current = { x: 70, y: 10, k: 0.75 };
                applyCanvasLiveViewport(containerRef.current, viewportRef.current, false);
            }}>zoom</button>
            <button onClick={() => applyCanvasNodeDragPreview(containerRef.current, { nodeIds: new Set(["image"]), x: 50, y: 18 })}>drag</button>
            <button onClick={() => useCanvasBehaviorStore.getState().update({ nodeAnimation: false })}>disable</button>
        </nav>
        <aside>
            {!idle && <ThinkingStatusTicker activity={assistant.activity} turn={live ? undefined : turn} open={open} onOpenChange={expand} segments={[]}/>}
            {step === "channel" && <App><ChannelDraft initial={channelNodes} onNodes={setChannelNodes}/></App>}
        </aside>
        <main ref={containerRef}>
            {nodes.map(n => <button key={n.id} className="node" style={{ left: viewport.x + n.position.x * viewport.k, top: viewport.y + n.position.y * viewport.k,
                width: n.width * viewport.k, height: n.height * viewport.k }}
                onClick={() => setClicked(true)}>{n.title}{clicked && "已点中"}</button>)}
            <CanvasAssistantNodeGeneration assistant={assistant} viewportState={viewportState} nodes={nodes} feedback={{}} onFitEmpty={focusNodesInView}
                launcherVisible={false} onConfirm={() => {}} onLocate={() => {}}/>
        </main>
    </CanvasCrewProvider>;
}
createRoot(document.getElementById("root")!).render(<QueryClientProvider client={query}><Harness/></QueryClientProvider>);
