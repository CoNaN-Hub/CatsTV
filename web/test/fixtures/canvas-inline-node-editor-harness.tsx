import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { App, ConfigProvider } from "antd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CanvasNode } from "@/components/canvas/canvas-node";
import { CanvasNodeActionContext } from "@/components/canvas/canvas-node-action-context";
import { CanvasNodePromptPanel } from "@/components/canvas/canvas-node-prompt-panel";
import { getAntThemeConfig } from "@/lib/app-theme";
import { canShowCanvasMediaStarter } from "@/lib/canvas/canvas-node-semantics";
import { isCanvasNodeGenerating } from "@/lib/canvas/canvas-node-task-state";
import { defaultModelCapabilityConfig } from "@/lib/model-capabilities";
import { resolvePromptDialogNode } from "@/pages/canvas/canvas-pointer-chrome";
import { useCanvasNodeClick } from "@/pages/canvas/use-canvas-node-click";
import { createCanvasPageUiStore } from "@/stores/canvas/use-canvas-page-ui-store";
import { createModelChannel, defaultConfig, useConfigStore } from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";

const mode = new URLSearchParams(location.search).get("mode") as keyof typeof types;
const types = { text: CanvasNodeType.Text, image: CanvasNodeType.Image, video: CanvasNodeType.Video, audio: CanvasNodeType.Audio };
const channel = createModelChannel({
    id: "local-fixture", name: "Fixture", baseUrl: "https://example.invalid", apiKey: "fixture",
    models: ["image-test", "video-test", "audio-production-studio-test"],
});
channel.modelProfiles = [
    { model: "image-test", capability: "image", displayName: "image-test", protocol: "openai-image", capabilityConfig: defaultModelCapabilityConfig("openai-image") },
    { model: "video-test", capability: "video", displayName: "video-test", protocol: "openai-videos", capabilityConfig: defaultModelCapabilityConfig("openai-videos") },
    { model: "audio-production-studio-test", capability: "audio", displayName: "audio-production-studio-test", protocol: "openai-audio", capabilityConfig: defaultModelCapabilityConfig("openai-audio") },
];
useConfigStore.setState({ config: {
    ...defaultConfig, channels: [channel], imageModel: "local-fixture::image-test", videoModel: "local-fixture::video-test", audioModel: "local-fixture::audio-production-studio-test",
} });

const pageUi = createCanvasPageUiStore();
const noop = () => {};

function Harness() {
    const [node, setNode] = useState<CanvasNodeData>({
        id: "sample", title: "Sample", type: types[mode], position: { x: 64, y: 80 },
        ...(mode === "audio" ? { width: 340, height: 120 } : { width: 420, height: 236 }),
    });
    const [agentNodeId, setAgentNodeId] = useState<string>();
    const nodesRef = useRef([node]);
    nodesRef.current = [node];
    const selected = pageUi(state => state.selectedNodeIds.has(node.id));
    const dialogNodeId = pageUi(state => state.dialogNodeId);
    const automatic = pageUi(state => state.dialogAutoOpened);
    const dialogNode = resolvePromptDialogNode(dialogNodeId === node.id ? node : null, automatic);
    const { handleSelectedNodeClick } = useCanvasNodeClick({
        pageUi, projectId: "fixture", nodesRef, bringNodeToFront: noop, setDrawingNodeId: noop,
    });
    const patch = (metadata: Partial<CanvasNodeMetadata>) => setNode(current => ({ ...current, metadata: { ...current.metadata, ...metadata } }));
    const inline = Boolean(dialogNode && canShowCanvasMediaStarter(dialogNode));
    const prompt = dialogNode && (
        <CanvasNodePromptPanel
            projectId="fixture" node={dialogNode} inline={inline} isRunning={isCanvasNodeGenerating(dialogNode)}
            onPromptChange={(_id, prompt) => patch({ prompt })}
            onConfigChange={(_id, metadata) => patch(metadata)}
            onGenerate={() => { throw new Error("The inline editor test must never submit generation"); }}
            onClose={() => pageUi.getState().setDialogNodeId(null)}
        />
    );

    return <CanvasNodeActionContext.Provider value={{ askAboutNode: (target) => setAgentNodeId(target.id) }}>
        <CanvasNode
            data={node} scale={1} isSelected={selected} isRelated={false} isFocusRelated={false} isConnectionTarget={false} showImageInfo={false}
            onMouseDown={() => {
                pageUi.getState().setSelectedNodeIds(new Set([node.id]));
                handleSelectedNodeClick(node);
            }}
            onOpenNodeStarter={() => {
                pageUi.getState().setSelectedNodeIds(new Set([node.id]));
                pageUi.getState().setDialogNodeId(canShowCanvasMediaStarter(node) ? node.id : null);
            }}
            inlinePrompt={inline ? prompt : undefined}
            onHoverStart={noop} onHoverEnd={noop} onConnectStart={noop} onResize={noop} onTitleChange={noop}
            onContentChange={(_id, content) => patch({ content })} onContextMenu={noop}
        />
        {!inline && <div style={{ position: "absolute", top: 340 }}>{prompt}</div>}
        {new URLSearchParams(location.search).has("local-run") && <>
            <button type="button" onClick={() => {
                patch({ nativeCreation: { id: "local-run", provider: "lovart", kind: "image", state: "running",
                    model: "youchuan/midjourney", ratio: "16:9", resolution: "2K", startedAt: Date.now(), sourceMedia: "sample" } });
                pageUi.getState().setDialogNodeId(null);
                pageUi.getState().setSelectedNodeIds(new Set());
            }}>模拟回执并取消选中</button>
            <button type="button" onClick={() => {
                const run = node.metadata?.nativeCreation;
                if (run) patch({ nativeCreation: { ...run, state: run.state === "running" ? "pending" : "running" } });
            }}>切换取回状态</button>
            <button type="button" onClick={() => patch({ status: "success", content: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24'/%3E" })}>载入上一版</button>
        </>}
        <output data-testid="agent-handoff">{agentNodeId}</output>
    </CanvasNodeActionContext.Provider>;
}

createRoot(document.getElementById("root")!).render(
    <ConfigProvider theme={getAntThemeConfig(false)}>
        <App><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Harness /></QueryClientProvider></App>
    </ConfigProvider>,
);
