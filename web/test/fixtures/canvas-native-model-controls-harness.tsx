import { useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "antd";
import { MemoryRouter } from "react-router";
import { HomeDashboard } from "@/pages/home/home-dashboard";
import "@/pages/home/home-dashboard.css";
import { CanvasNodePromptPanel } from "@/components/canvas/canvas-node-prompt-panel";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { applyNodeConfigPatch } from "@/lib/canvas/canvas-project-domain";
import { SettingsModelCatalog, useExternalModelCounts } from "@/pages/settings/settings-model-catalog";
import { CliConnections } from "@/pages/settings/canvas-feature-settings";
import type { CanvasProviderSection } from "@/lib/creation-channels";
import { ConnectionCenter } from "@/pages/settings/connection-center";
import { CanvasAssistantGenerationPreferences } from "@/pages/canvas/canvas-assistant-generation-preferences";
import { defaultConfig } from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { buildReferenceGraph } from "./canvas-reference-graph";
import { h3AspectConfig } from "./h3-aspect-config";

const params = new URLSearchParams(location.search);
const references: CanvasResourceReference[] = params.has("linked") ? [{
    id: "fixture", nodeId: "upstream", kind: "image", active: true, label: "图片1", title: "小猫",
    storageKey: "resource:fixture-image", previewUrl: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='32' height='32'/%3E",
}] : [];
const config = params.has("api") ? h3AspectConfig() : defaultConfig;

function Catalog({ onOpen }: { onOpen: (provider: string) => void }) {
    const count = useExternalModelCounts(true);
    return <>
        <output aria-label="可用视频模型数">{count("video", 0)}</output>
        <SettingsModelCatalog config={config} section="video" models={[]} onManage={() => {}} onManageExternal={onOpen} />
    </>;
}

function Harness() {
    const [node, setNode] = useState<CanvasNodeData>({
        id: "video", title: params.has("image") ? "AI 打光" : "视频", type: params.has("image") ? CanvasNodeType.Image : CanvasNodeType.Video, position: { x: 0, y: 0 }, width: 420, height: 250,
        metadata: { composerContent: "小猫沿着窗台散步", ...(params.has("explicit") ? { size: "16:9", vquality: "1080", seconds: "30" } : {}),
            creationModelSelection: params.has("image") ? { provider: "codex", settings: { model: "image_gen" } }
                : params.has("disconnected") ? { provider: "libtv", settings: { model: "Lib Video" } } : undefined },
    });
    const [submission, submit] = useState<unknown>(null);
    const [provider, open] = useState("");
    const [current, select] = useState<CanvasProviderSection>();
    const graph = buildReferenceGraph(node, references);
    const source = graph.referenceNodes[1];
    if (source?.metadata) source.metadata.externalCreation = { provider: "lovart", runId: "fixture-job" };
    if (params.has("center")) return <main>{current
        ? <CliConnections provider={current} select={select} manageChannels={() => {}} />
        : <ConnectionCenter channels={config.channels} openProvider={select} manageChannels={() => {}} openOllama={() => {}} />}
    </main>;
    if (params.has("assistant")) return <main>生成偏好
        <CanvasAssistantGenerationPreferences canvasId="fixture" sessionId={null} onClose={() => {}} allowLocal
            defaults={{ video: { model: "local-libtv::Lib Video" } }} onExternal={item => open(item ?? "")} />
        <output hidden aria-label="打开渠道">{provider}</output>
    </main>;
    return <main style={{ width: 420, margin: "100px auto" }}>
        {params.has("catalog") ? <Catalog onOpen={open} /> : <section style={{ height: 250 }}>
            <CanvasNodePromptPanel projectId="fixture" config={config} node={node} isRunning={false} inline
                {...graph} mentionReferences={references} onOpenProviderSettings={open}
                onPromptChange={(_id, composerContent) => setNode(prev => applyNodeConfigPatch(prev, { composerContent }))}
                onConfigChange={(_id, patch) => setNode(prev => applyNodeConfigPatch(prev, patch))}
                onGenerate={() => { throw new Error("Unexpected API generation"); }}
                nativeGeneration={{ enabled: true, async submit(_id, input) { submit(input); return true; },
                    async recoverAngles() {}, async confirm() {}, async resume() {} }} />
        </section>}
        <output hidden aria-label="请求">{JSON.stringify(submission)}</output>
        <output hidden aria-label="打开渠道">{provider}</output>
        <output hidden aria-label="节点">{JSON.stringify(node.metadata)}</output>
    </main>;
}

createRoot(document.getElementById("root")!).render(
    <QueryClientProvider client={new QueryClient()}><App>{params.has("activity")
        ? <MemoryRouter><HomeDashboard loading={false} projects={[{
            id: "film", title: "云间之旅", createdAt: "2026-03-10", updatedAt: "2026-03-10", nodeCount: 2, previewNodes: [], revision: 1,
        }]} activity={["active", "waiting"].map(id => ({
            projectTitle: "云间之旅", canvasId: "film", nodeId: id,
            run: { id, provider: "pippit", kind: "video", model: "Seedance_2.5_flash", state: "pending", startedAt: Date.now() - 95000 },
        }))} /></MemoryRouter> : <Harness />}</App></QueryClientProvider>,
);
