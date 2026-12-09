import { App } from "antd";
import { QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";

import { buildCanvasAgentMentionReferences } from "@/lib/canvas/canvas-resource-references";
import { appQueryClient } from "@/lib/query-client";
import { CanvasAssistantSidebar } from "@/pages/canvas/canvas-assistant-sidebar";
import { useCanvasAssistant } from "@/pages/canvas/use-canvas-assistant";
import { configureApiRuntime } from "@/services/api/request";
import { hydrateModelConfig } from "@/services/model-config-repository";
import type { CanvasNodeData } from "@/types/canvas";

configureApiRuntime(location.origin + "/api", "synthetic-desktop-stream");
await hydrateModelConfig();

const nodes: CanvasNodeData[] = [
    { id: "private-node-ref", type: "text", title: "夜赛设定", position: { x: 0, y: 0 }, width: 250, height: 100, metadata: {} },
    { id: "delivered-race-card", type: "text", title: "夜赛分镜", position: { x: 0, y: 0 }, width: 250, height: 100, metadata: {} },
];
const references = buildCanvasAgentMentionReferences(nodes);

function Harness() {
    const assistant = useCanvasAssistant({ canvasId: "dialogue-canvas" });
    const [located, setLocated] = useState<{ ids: string[]; highlightMs?: number }>();
    return <App>
        <div style={{ height: "85vh", display: "flex" }}>
            <CanvasAssistantSidebar assistant={assistant} canvasTitle="Phase 1 对话" dockable readOnly={false}
                nodes={nodes} selectedNodeIds={[]} references={references} onOpenDispatch={() => {}}
                onLocateNodes={(ids, options) => setLocated({ ids, highlightMs: options?.highlightMs })} onRunProposal={() => {}} onOpenModelSettings={() => {}} />
        </div>
        <button type="button" onClick={() => void assistant.send("帮我想两份赛车剧本", [], [], { agentMode: "super" })}>发送测试需求</button>
        <output aria-label="已定位节点" data-highlight-ms={located?.highlightMs}>{located?.ids.join(",")}</output>
    </App>;
}

createRoot(document.getElementById("root")!).render(<MemoryRouter><QueryClientProvider client={appQueryClient}><Harness /></QueryClientProvider></MemoryRouter>);
