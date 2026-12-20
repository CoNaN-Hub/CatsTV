import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { createRoot } from "react-dom/client";
import { App } from "antd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useCanvasGeneration } from "../../src/pages/canvas/use-canvas-generation";
import { useCanvasStoryboard } from "../../src/pages/canvas/use-canvas-storyboard";
import { useCanvasGenerationBatches } from "../../src/pages/canvas/use-canvas-generation-batches";
import { createStoryboardRow } from "../../src/lib/canvas/canvas-project-domain";
import { resetInterruptedGeneration } from "../../src/lib/canvas/canvas-project-generation";
import { useConfigStore } from "../../src/stores/use-config-store";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "../../src/types/canvas";
import { createCanvasPageUiStore } from "../../src/stores/canvas/use-canvas-page-ui-store";
const pageUi = createCanvasPageUiStore();

// Drives the real storyboard request next to the real useCanvasGeneration, so a
// later remote copy goes through the same restore and late recovery path the
// project lifecycle uses while the storyboard request is still in flight.

useConfigStore.setState({ isAiConfigReady: () => true });

const initialNodes: CanvasNodeData[] = [
    { id: "style", type: CanvasNodeType.Text, title: "画风", position: { x: 0, y: 0 }, width: 320, height: 180, metadata: { workflowKind: "styleboard", content: "写实电影感", stylePresetId: "cinematic" } },
    { id: "script", type: CanvasNodeType.Script, title: "分镜", position: { x: 400, y: 0 }, width: 640, height: 420, metadata: { status: "idle" } },
];

type StoryboardHarness = {
    generate(): void;
    setupClips(includeSolo?: boolean): void;
    removeRow(rowId: string): void;
    unbindRow(rowId: string): void;
    generateClip(mode: "direct" | "keyframe", ids: string[]): void;
    remoteLoad(extra: CanvasNodeData[]): void;
    takeOver(): void;
    snapshot(): { nodes: CanvasNodeData[]; connections: CanvasConnection[]; submissions: string[]; settled: boolean | undefined | "pending" };
};
declare global {
    interface Window {
        storyboardHarness?: StoryboardHarness;
    }
}

function Harness() {
    const nodesRef = useRef<CanvasNodeData[]>(initialNodes);
    const connectionsRef = useRef<CanvasConnection[]>([]);
    const submissions = useRef<string[]>([]);
    const setConnections = useCallback<Dispatch<SetStateAction<CanvasConnection[]>>>((value) => {
        connectionsRef.current = typeof value === "function" ? value(connectionsRef.current) : value;
    }, []);
    const [nodes, setNodesState] = useState<CanvasNodeData[]>(initialNodes);
    const setNodes = useCallback<Dispatch<SetStateAction<CanvasNodeData[]>>>((value) => {
        if (typeof value === "function") {
            setNodesState((current) => {
                const next = value(current);
                nodesRef.current = next;
                return next;
            });
            return;
        }
        nodesRef.current = value;
        setNodesState(value);
    }, []);
    const generation = useCanvasGeneration({ projectId: "canvas-a", projectLoaded: true, nodes, nodesRef, setNodes });
    const handleGenerateNode = useCallback(async (nodeId: string, _mode: string, prompt: string) => {
        submissions.current.push(prompt);
        setNodes((current) => current.map((node) => node.id === nodeId ? { ...node, metadata: { ...node.metadata, content: "result.mp4", status: "success" } } : node));
    }, [setNodes]);
    const { enqueueGenerationBatch } = useCanvasGenerationBatches({ projectId: "canvas-a", projectLoaded: true, nodes, nodesRef, setNodes, handleGenerateNode });
    const storyboard = useCanvasStoryboard({ pageUi,
        projectId: "canvas-a",
        addedSkills: [],
        nodesRef,
        connectionsRef,
        setNodes,
        setConnections,
        enqueueGenerationBatch,
        startGenerationRequest: generation.startGenerationRequest,
        finishGenerationRequest: generation.finishGenerationRequest,
    });
    const latest = useRef({ generation, storyboard });
    latest.current = { generation, storyboard };
    const settledRef = useRef<boolean | undefined | "pending">(undefined);

    useEffect(() => {
        window.storyboardHarness = {
            setupClips(includeSolo) {
                const script = initialNodes[1];
                const rows = ["a", "b"].map((id, index) => createStoryboardRow(index + 1, { id, durationSeconds: 4, videoNodeId: "clip", videoMotionPrompt: id }));
                if (includeSolo) rows.push(createStoryboardRow(3, { id: "c", durationSeconds: 5, imageNodeId: "frame", videoMotionPrompt: "反打" }));
                const prompt = "0–4 秒全景，4–8 秒近景";
                setConnections([
                    { id: "shared", fromNodeId: "script", toNodeId: "clip", relation: "storyboard-output" },
                    { id: "first", fromNodeId: "frame", toNodeId: "clip", relation: "storyboard-asset-reference" },
                ]);
                setNodes([
                    { ...script, metadata: { storyboard: { rows, visibleColumns: [], referenceNodeIds: [] } } },
                    { ...script, type: CanvasNodeType.Image, id: "frame", metadata: { content: "frame.png" } },
                    { ...script, type: CanvasNodeType.Video, id: "clip", metadata: { prompt, composerContent: prompt, seconds: "8", model: "fixture::combined", videoEditOperation: "image_to_video", videoStartFrameNodeId: "frame" } },
                ]);
            },
            removeRow(rowId) {
                latest.current.storyboard.removeScriptRow("script", rowId);
            },
            unbindRow(rowId) {
                latest.current.storyboard.updateScriptRow("script", rowId, { videoNodeId: undefined });
            },
            generateClip(mode, ids) {
                const { createAndGenerateScriptVideos, generateScriptVideos, createScriptVideoNodes } = latest.current.storyboard;
                createScriptVideoNodes("script");
                void (mode === "direct" ? createAndGenerateScriptVideos("script", ids) : generateScriptVideos("script", ids));
            },
            generate() {
                settledRef.current = "pending";
                void latest.current.storyboard.generateScriptRows("script", "拆分镜头").then((result) => { settledRef.current = result ?? undefined; });
            },
            remoteLoad(extra) {
                // Remote copy = the live graph the client already autosaved plus nodes this client never saw.
                const restored = resetInterruptedGeneration([...nodesRef.current.filter((node) => !extra.some((item) => item.id === node.id)), ...extra]);
                nodesRef.current = restored;
                setNodesState(restored);
            },
            takeOver() {
                // Another generation path claims the script node through the shared request registry.
                latest.current.generation.startGenerationRequest("script", "script", "script");
                setNodes((current) => current.map((node) => (node.id === "script" ? { ...node, metadata: { ...node.metadata, status: "loading", taskStage: "接管" } } : node)));
            },
            snapshot() {
                return { nodes: nodesRef.current, settled: settledRef.current, connections: connectionsRef.current, submissions: submissions.current };
            },
        };
    }, [setNodes, setConnections]);

    return <pre id="snapshot">{JSON.stringify(nodes)}</pre>;
}

createRoot(document.getElementById("root")!).render(
    <QueryClientProvider client={new QueryClient()}>
        <App>
            <Harness />
        </App>
    </QueryClientProvider>,
);
