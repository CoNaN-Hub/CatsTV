import { App } from "antd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, useSearchParams } from "react-router";
import { CanvasNodePromptPanel } from "@/components/canvas/canvas-node-prompt-panel";
import { defaultConfig, encodeChannelModel, type AiConfig } from "@/stores/use-config-store";
import { CanvasExternalCreation } from "@/pages/canvas/canvas-external-creation";
import { useCanvasNativeNodeGeneration } from "@/pages/canvas/use-canvas-native-node-generation";
import { useCanvasExternalCreation } from "@/pages/canvas/use-canvas-external-creation";
import { ModelChannelDisplaySettings } from "@/pages/settings/model-channel-display-settings";
import { isCanvasNodeGenerating } from "@/lib/canvas/canvas-node-task-state";
import { writeCanvasNodePrompt } from "@/lib/canvas/canvas-node-prompt";
import { mediaConversionSourceFingerprint } from "@/lib/canvas/media-conversion-fingerprint";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const fixtureConfig: AiConfig = {
    ...defaultConfig, model: encodeChannelModel("fixture-api", "image-fixture"),
    channels: [{ id: "fixture-api", name: "Fixture API", baseUrl: "http://example.test/v1", apiKey: "fixture", secretKey: "", apiFormat: "openai",
        models: ["image-fixture"], modelProfiles: [{ model: "image-fixture", capability: "image" }] }],
};

const initial: CanvasNodeData[] = [
    { id: "image", type: CanvasNodeType.Image, title: "图片节点", position: { x: 20, y: 20 }, width: 400, height: 300,
        metadata: { composerContent: "一片春天的草地", nodeRole: "generator" } },
    { id: "other", type: CanvasNodeType.Image, title: "其他节点", position: { x: 500, y: 20 }, width: 200, height: 160,
        metadata: { storageKey: "resource:existing-image" } },
];

function Harness() {
    const [query] = useSearchParams();
    const requestedKind = query.get("kind");
    const kind = requestedKind === "video" || requestedKind === "audio" ? requestedKind : "image";
    const regenerate = query.has("regenerate");
    const previous = kind === "video" ? { model: "Omni 1.2 Flash", ratio: "16:9", resolution: "360p", durationSeconds: 3 } : {};
    const [apiSubmission, setApiSubmission] = useState("");
    const [showPrompt, setShowPrompt] = useState(true);
    const [nodes, setState] = useState(() => [
        { ...initial[0], type: kind === "video" ? CanvasNodeType.Video : kind === "audio" ? CanvasNodeType.Audio : CanvasNodeType.Image,
            metadata: query.has("square") ? {
                ...initial[0].metadata, storageKey: "resource:previous", resultOrigin: "generated" as const,
                prompt: "云海 --ar 16:9 --niji 8", composerContent: "云海 --ar 16:9 --niji 8",
                externalCreation: { provider: "lovart" as const, runId: "previous-creation", settings: { model: "youchuan/midjourney", ratio: "1:1" } },
            } : query.has("recover") ? { ...initial[0].metadata, creationModelSelection: null, nativeCreation: {
                id: "saved-receipt", provider: "lovart" as const, kind: "image" as const, state: "running" as const,
                request: query.has("unacknowledged") ? { prompt: "原来的提示词" } : undefined,
                sourceMedia: mediaConversionSourceFingerprint(initial[0]), needsConfirmation: true,
                detail: "timeout of 15000ms exceeded", model: "studio/art-v1",
            } } : regenerate ? { ...initial[0].metadata, storageKey: "resource:previous", resultOrigin: "generated" as const,
                externalCreation: { provider: kind === "image" ? "gemini-web" as const : "google-flow" as const, runId: "previous-creation",
                    settings: query.has("legacy") ? undefined : previous } } : initial[0].metadata },
        initial[1],
    ]);
    const nodesRef = useRef(nodes);
    const setNodes: Dispatch<SetStateAction<CanvasNodeData[]>> = useCallback(value => {
        nodesRef.current = typeof value === "function" ? value(nodesRef.current) : value;
        setState(nodesRef.current);
    }, []);
    const generation = useCanvasNativeNodeGeneration({ enabled: query.get("readonly") !== "1", canvasId: "native-test", nodesRef, setNodes });
    const [external, setExternal] = useState(query.has("external"));
    const delivery = useCanvasExternalCreation({ canvasId: "native-test", readOnly: false, nodesRef,
        insert: async payloads => {
            const added = payloads.map((payload, index): CanvasNodeData => ({ id: `delivered-${index}`, type: payload.kind as CanvasNodeType,
                title: payload.title, position: { x: 0, y: 0 }, width: 100, height: 100, metadata: {
                    externalCreation: payload.externalCreation, prompt: payload.generationPrompt, storageKey: "storageKey" in payload ? payload.storageKey : undefined,
                } }));
            setNodes(current => [...current, ...added]);
            return added;
        } });
    const node = nodes[0];
    const busy = isCanvasNodeGenerating(node);
    return <>
        {query.has("visibility") && <ModelChannelDisplaySettings config={fixtureConfig} />}
        <button type="button" onClick={() => setShowPrompt(false)}>关闭编辑器</button>
        {showPrompt && <div style={{ width: 400, height: 300 }}>
            <CanvasNodePromptPanel projectId="native-test" config={fixtureConfig} node={node} isRunning={busy} onPromptChange={(id, prompt) =>
                setNodes(current => current.map(item => item.id === id ? writeCanvasNodePrompt(item, prompt) : item))}
                onConfigChange={(id, patch) => setNodes(current => current.map(item => item.id === id ? { ...item, metadata: { ...item.metadata, ...patch } } : item))}
                onGenerate={(id, mode, prompt) => setApiSubmission(`${id}|${mode}|${node.metadata?.model}|${prompt}`)}
                nativeGeneration={generation} />
        </div>}
        <output aria-label="API 提交">{apiSubmission}</output>
        <output aria-label="当前节点结果">{node.metadata?.storageKey || ""}</output>
        <output aria-label="当前节点尺寸">{node.width} × {node.height}</output>
        <output aria-label="当前成品提示词">{node.metadata?.prompt || ""}</output>
        <output aria-label="其他节点结果">{nodes[1].metadata?.storageKey}</output>
        <output aria-label="自动新增结果数">{nodes.length - 2}</output>
        {external && <CanvasExternalCreation canvasId="native-test" canvasTitle="测试画布" sessionId="cli-test" prompt="树叶被风吹动" initialProvider="dreamina"
            target={query.has("target") ? { id: node.id, kind: kind === "video" ? "video" : "image", title: "已选原节点" } : undefined}
            onSubmitToNode={(nodeId, jobId, provider, input) => generation.submit(nodeId, { ...input, provider, request: { prompt: input.prompt } }, jobId)}
            onClose={() => setExternal(false)} {...delivery} />}
    </>;
}

createRoot(document.getElementById("root")!).render(<BrowserRouter><QueryClientProvider client={new QueryClient()}>
    <App><Harness /></App>
</QueryClientProvider></BrowserRouter>);
