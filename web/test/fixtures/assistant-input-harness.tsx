import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { useContext, useEffect, useRef, useState } from "react";
import { useCanvasNodeState } from "@/pages/canvas/use-canvas-document-state";
import { CanvasCrewContext } from "@/pages/canvas/canvas-crew-context";
import { CanvasCrewOverlay } from "@/pages/canvas/canvas-crew-overlay";
import { CanvasCrewProvider } from "@/pages/canvas/canvas-crew-provider";
import { useCanvasNativeNodeGeneration } from "@/pages/canvas/use-canvas-native-node-generation";
import { App } from "antd";
import AgentConnections from "@/pages/agents";
import { CanvasNodeActionContext } from "@/components/canvas/canvas-node-action-context";
import { CanvasNodeStarter } from "@/components/canvas/canvas-node-starter";
import { useCanvasAssistant } from "@/pages/canvas/use-canvas-assistant";
import type { GoalTaskLocation } from "@/pages/canvas/canvas-goal-progress";
import { CanvasAssistantSidebar } from "@/pages/canvas/canvas-assistant-sidebar";
import type { ChatNativeGeneration } from "@/pages/chat/chat-native-drafts";
import { CanvasAssistantLauncher, useCanvasAssistantLauncher } from "@/pages/canvas/canvas-workbench-assistant";
import { useCanvasNodeHandoff } from "@/pages/canvas/use-canvas-node-handoff";
import { CanvasNodeType, type CanvasNativeCreationRun, type CanvasNodeData } from "@/types/canvas";
import { configureApiRuntime } from "@/services/api/request";
import { hydrateModelConfig } from "@/services/model-config-repository";
import { resourceFileUrl, resourceStorageKey } from "@/services/api/resources";
import { useAssetStore } from "@/stores/use-asset-store";
import { appQueryClient } from "@/lib/query-client";
import { assetLibraryQueryKey } from "@/components/assets/asset-view-session";
import { isNativeDesktopRuntime } from "@/lib/runtime-mode";
import { readAssistantInputDraft } from "@/services/assistant-attachments";
import { saveAssistantGenerationPreferences } from "@/lib/canvas/assistant-generation-preferences";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { defaultModelCapabilityConfig } from "@/lib/model-capabilities";
import { createModelChannel, defaultConfig, useConfigStore } from "@/stores/use-config-store";
import "@/pages/canvas/canvas-assistant-sidebar.css";
import "@/pages/canvas/canvas-crew.css";
import "@/components/canvas/canvas-workbench-controls.css";

configureApiRuntime(location.origin + "/api", "synthetic-desktop-preview");
await hydrateModelConfig();
if (new URLSearchParams(location.search).has("generationPreferences")) {
    const channel = createModelChannel({ id: "prefs-fixture", name: "测试", enabled: true,
        apiKey: "fixture", baseUrl: "https://example.invalid", models: ["偏好图片", "偏好视频", "偏好声音"] });
    const video = defaultModelCapabilityConfig("openai-videos").video!;
    channel.modelProfiles = [
        { model: "偏好声音", capability: "audio", protocol: "openai-audio", capabilityConfig: defaultModelCapabilityConfig("openai-audio") },
        { model: "偏好图片", capability: "image", protocol: "openai-image", capabilityConfig: defaultModelCapabilityConfig("openai-image") },
        { model: "偏好视频", capability: "video", protocol: "openai-videos", capabilityConfig: {
            version: 1, video: { ...video, ratios: ["16:9", "9:16"], resolutions: ["720p", "1080p"] },
        } },
    ];
    useConfigStore.setState({ config: { ...defaultConfig, channels: [channel] }, isAiConfigReady: true });
}
const initialAssetQuery = assetLibraryQueryKey("fixture");
const changedCanvases: string[] = [], changedNodes: string[][] = [], locatedNodes: string[][] = [];
const references: CanvasResourceReference[] = [
    { id: "node:n1", nodeId: "n1", kind: "image", label: "画布人像", title: "画布人像", active: true, storageKey: resourceStorageKey("existing"), previewUrl: resourceFileUrl("existing") },
    { id: "node:n2", nodeId: "n2", kind: "video", label: "雨夜片段", title: "雨夜片段", active: true },
];
const handoffNodes: CanvasNodeData[] = [
    { id: "n1", type: CanvasNodeType.Image, title: "图片" },
    { id: "n2", type: CanvasNodeType.Video, title: "视频" },
    { id: "n3", type: CanvasNodeType.Text, title: "文字" },
    { id: "n4", type: CanvasNodeType.Audio, title: "音频" },
].map(node => ({ ...node, position: { x: 0, y: 0 }, width: 240, height: 180 }));
const nativeCalls: unknown[] = [];
function useNativeDraftFixture(enabled: boolean) {
    const [run, setRun] = useState<CanvasNativeCreationRun>();
    if (!enabled) return {};
    const nativeGeneration: ChatNativeGeneration = {
        enabled,
        async submit(nodeId, input) {
            nativeCalls.push({ action: "submit", nodeId, input });
            setRun({ ...input, id: "video-quote", sourceMedia: "", state: "awaiting_confirmation", confirmationCredits: 12 });
            return true;
        },
        async resume(nodeId, run) { nativeCalls.push({ action: "resume", nodeId, run }); },
        async confirm(nodeId, run) {
            nativeCalls.push({ action: "confirm", nodeId, run });
            setRun({ ...run, state: "running", startedAt: Date.now() });
        },
    };
    const completed: CanvasNodeData = { ...handoffNodes[0], title: "雨夜海报", metadata: {
        status: "success", storageKey: resourceStorageKey("existing"),
        nativeCreation: { id: "poster", provider: "codex", kind: "image", state: "completed", sourceMedia: "", startedAt: 1000, completedAt: 88000 },
        externalCreation: { provider: "codex", runId: "poster" },
    } };
    const nodes: CanvasNodeData[] = [
        completed,
        ...["【背景音乐】片头", "【音效】门铃", "【配音】旁白"].map((title, index) => ({
            ...handoffNodes[3], id: "sound" + index, title, metadata: { prompt: ["轻快钢琴曲", "门铃响两声", "我听见音乐和音效"][index] },
        })),
        { ...handoffNodes[0], id: "draft-image", metadata: { prompt: "根据照片制作标志", nativeCreation: run } },
        { ...completed, id: "replaced", title: "已替换的作品", metadata: { ...completed.metadata, externalCreation: { provider: "codex", runId: "another-run" } } },
        { ...handoffNodes[1], metadata: { prompt: "雨夜中的霓虹缓慢亮起", nativeCreation: run } },
        { ...handoffNodes[1], id: "foreign", metadata: { prompt: "跨画布同名节点" } },
        { ...handoffNodes[1], id: "existing", metadata: { prompt: "旧草稿" } },
    ];
    return { nodes, nativeGeneration };
}
appQueryClient.setQueryData(initialAssetQuery, { total: 0 });
if (new URLSearchParams(location.search).has("savedImage")) {
    saveAssistantGenerationPreferences("input-canvas", "s1", { image: { model: "local-pippit::图片模型 2.5 Pro", resolution: "2K" } });
}
if (new URLSearchParams(location.search).has("aesthetic")) {
    saveAssistantGenerationPreferences("input-canvas", "s1", { image: { model: "local-pippit::图片美学模型 V8.2", size: "16:9", resolution: "1K" } });
}
if (new URLSearchParams(location.search).has("savedMedia")) {
    saveAssistantGenerationPreferences("input-canvas", "s1", {
        image: { model: "local-lovart::studio/art" },
        video: { model: "local-dreamina::movie", size: "9:16" },
        music: { model: "local-libtv::sound" },
        speech: { model: "local-libtv::sound", voice: "speaker" },
    });
}
Object.assign(window, { assistantInputFixture: {
    assets: () => useAssetStore.getState().assets.map(asset => ({ id: asset.id, title: asset.title, kind: asset.kind, data: asset.data })),
    draft: () => readAssistantInputDraft("input-canvas"),
    nativeLocal: isNativeDesktopRuntime,
    libraryInvalidated: () => appQueryClient.getQueryState(initialAssetQuery)?.isInvalidated,
    changedCanvases: () => [...changedCanvases],
    changedNodes: () => [...changedNodes],
    locatedNodes: () => [...locatedNodes],
    nativeCalls: () => nativeCalls,
} });
function ImageResults({ nodes }: { nodes: CanvasNodeData[] }) {
    const crew = useContext(CanvasCrewContext)?.state;
    const containerRef = useRef<HTMLDivElement>(null);
    const viewport = { x: 5, y: 110, k: 0.68 / Math.max(2, nodes.length) };
    const viewportRef = { current: viewport };
    return <div ref={containerRef} style={{ position: "relative", width: 540, height: 400 }}>
        {nodes.map(n => <output key={n.id} data-testid={n.id} data-state={n.metadata?.nativeCreation?.state}>{n.metadata?.storageKey}</output>)}
        {crew && <CanvasCrewOverlay crew={crew} nodes={nodes} cards={[]}
            viewportState={{ containerRef, viewportRef, viewport, size: { width: 540, height: 400 } }}/>}
    </div>;
}

function DirectImage({ assistant }: { assistant: ReturnType<typeof useCanvasAssistant> }) {
    const { nodes, nodesRef, setNodes } = useCanvasNodeState();
    useEffect(() => {
        if (nodesRef.current.length) return;
        const batch = assistant.turns.find(t => t.change?.createdNodeIds?.includes("frame1"))?.nativeExecution;
        if (batch) {
            setNodes(batch.prompts.map((prompt, i) => ({ ...handoffNodes[0], id: batch.nodeIds[i],
                title: "首帧 0" + (i + 1), width: 720, height: 405, position: { x: 780 * i, y: 0 }, metadata: { prompt } })));
        } else if (assistant.turns.some(t => t.change?.createdNodeIds?.includes("draw"))) {
            setNodes([{ ...handoffNodes[0], id: "draw", title: "晨雾", metadata: { prompt: "晨雾金色逆光，云朵在山间流动。".repeat(100) } }]);
        }
    }, [assistant.turns, nodesRef, setNodes]);
    const generation = useCanvasNativeNodeGeneration({ enabled: true, canvasId: "input-canvas", nodesRef, setNodes });
    return <div style={{ height: "100vh", display: "flex" }}>
        <CanvasCrewProvider enabled local editable nativeGeneration={generation} assistant={assistant} connections={[]}
            projects={[]} nodes={nodes} nodeById={new Map(nodes.map(node => [node.id, node]))} runningProposalIds={new Set()}>
            <CanvasAssistantSidebar hidden={!assistant.open} assistant={assistant} canvasTitle="晨雾" dockable readOnly={false}
                nodes={nodes} nativeGeneration={generation} selectedNodeIds={[]} references={[]}
                onLocateNodes={() => {}} onRunProposal={() => {}} onOpenModelSettings={() => {}} />
            <button onClick={() => assistant.setOpen(!assistant.open)}>切换面板</button>
            <output data-testid="direct-output">{nodes[0]?.metadata?.storageKey}</output>
            <ImageResults nodes={nodes} />
        </CanvasCrewProvider>
    </div>;
}

function Harness() {
    const [externalOpen, setExternalOpen] = useState(false);
    const [selection, setSelection] = useState<string[]>([]);
    const [taskDiscussion, setTaskDiscussion] = useState<GoalTaskLocation>();
    const [nodeDictationAvailable, setNodeDictationAvailable] = useState(false);
    const params = new URLSearchParams(location.search);
    const nativeDraft = useNativeDraftFixture(params.has("nativeDraft"));
    const inline = params.has("inline");
    const workbench = params.has("workbench");
    const assistant = useCanvasAssistant({ canvasId: params.has("otherCanvas") ? "other-canvas" : "input-canvas", initialOpen: !inline, onCanvasChanged: (canvasId, nodeIds) => { changedCanvases.push(canvasId); changedNodes.push(nodeIds); } });
    const surface = useRef<HTMLDivElement>(null);
    const open = () => assistant.setOpen(true);
    const handoff = useCanvasNodeHandoff(assistant, open, () => {});
    const launch = useCanvasAssistantLauncher(surface, inline, open, "input-canvas", selection);
    const { send, reloadHistory } = assistant;
    useEffect(() => {
        Object.assign((window as any).assistantInputFixture, { locateTask: setTaskDiscussion, goalTeam: assistant.goalTeam });
    }, [assistant.goalTeam]);
    useEffect(() => {
        Object.assign((window as any).assistantInputFixture, { reloadHistory, sendIfIdle: (sessionId: string) =>
            send("核对已绑定节点", [], [], { agentMode: "super" }, { onlyWhenIdleInSession: sessionId }) });
    }, [reloadHistory, send]);
    if (params.has("directImage")) return <App><DirectImage assistant={assistant}/></App>;
    if (params.has("externalAgent")) {
        return <App>
            <button type="button" onClick={() => setExternalOpen(true)}>连接外部 Agent</button>
            {externalOpen ? <AgentConnections onClose={() => setExternalOpen(false)} /> : null}
        </App>;
    }
    const launcher = <CanvasAssistantLauncher {...launch.composer} assistant={assistant} references={references} onOpen={open}
        onDictationAvailabilityChange={setNodeDictationAvailable}
        onLocateReferences={nodeIds => { locatedNodes.push(nodeIds); }}
        onRemoveCanvasSelection={nodeId => setSelection(current => current.filter(id => id !== nodeId))} />;
    return <App><div ref={surface} data-workbench-controls={workbench || undefined} style={{ height: "100vh", width: "100%", display: "flex" }}>
        {params.has("pickCanvas") && <div id="canvas-main" style={{ position: "absolute", inset: "0 0 0 460px" }}>
            <div data-canvas-editor style={{ position: "relative", height: "100%" }}>
                <button type="button" data-node-id="n1" onClick={() => setSelection(["n1"])} aria-pressed={selection.includes("n1")}
                    style={{ position: "absolute", top: 120, left: 50 }}>画布人像</button>
            </div>
        </div>}
        {params.has("handoff") ? <div style={{ position: "absolute", right: 0, zIndex: 20 }}>
            <CanvasNodeActionContext.Provider value={{ askAboutNode: handoff }}>
                {handoffNodes.map(node => <div role="group" aria-label={node.title} key={node.id}>
                    <CanvasNodeStarter node={node} media={node.type !== CanvasNodeType.Text}><span>{node.title}</span></CanvasNodeStarter>
                </div>)}
            </CanvasNodeActionContext.Provider>
        </div> : null}
        <CanvasAssistantSidebar chat={params.has("chat")} hidden={!assistant.open} assistant={assistant} canvasTitle="附件流程验证" dockable readOnly={false}
            taskDiscussion={taskDiscussion}
            nodes={params.has("handoff") ? handoffNodes : nativeDraft.nodes} nativeGeneration={nativeDraft.nativeGeneration}
            selectedNodeIds={[]} references={references}
            onLocateNodes={nodeIds => { locatedNodes.push(nodeIds); }} onRunProposal={() => {}} onOpenModelSettings={() => {}} />
        {!assistant.open && <>
                <div data-canvas-viewport style={{ position: "absolute", inset: 0 }} onClick={event => { if (event.target === event.currentTarget) setSelection([]); }}>
                    <div data-node-id="n1" onClick={event => setSelection(current => event.shiftKey ? [...new Set([...current, "n1"])] : ["n1"])} style={{ position: "absolute", top: 100, left: 100, width: 180, height: 100 }}>画布人像</div>
                    <div data-node-id="n2" className="node-element" data-node-selected={selection.includes("n2")}
                        onClick={event => setSelection(current => event.shiftKey ? [...new Set([...current, "n2"])] : ["n2"])}
                        style={{ position: "absolute", top: 100, left: 320, width: 180, height: 100 }}>
                        {params.has("nodeDictation") ? <CanvasNodeActionContext.Provider value={{ askAboutNode: handoff, nodeDictationAvailable }}>
                            <CanvasNodeStarter node={handoffNodes[1]} onOpen={() => {}} />
                        </CanvasNodeActionContext.Provider> : "雨夜片段"}
                    </div>
                </div>
                {workbench ? <div className="canvas-main-toolbar canvas-workbench-toolbar" style={{ position: "absolute", insetInline: 16, bottom: 16 }}>
                    <div className="canvas-workbench-create">
                        {launcher}
                        <button type="button" className="canvas-workbench-add" aria-label="添加节点">+</button>
                    </div>
                </div> : launcher}
            </>}
    </div>
    </App>;
}
createRoot(document.getElementById("root")!).render(<MemoryRouter><QueryClientProvider client={appQueryClient}><Harness /></QueryClientProvider></MemoryRouter>);
