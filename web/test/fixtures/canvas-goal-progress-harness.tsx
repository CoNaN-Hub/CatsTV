import { QueryClientProvider } from "@tanstack/react-query";
import { App } from "antd";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { CanvasNodeActionContext } from "@/components/canvas/canvas-node-action-context";
import { NodeExternalHeader } from "@/components/canvas/node-external-header";
import { canvasThemes } from "@/lib/canvas-theme";
import { contributeSlot } from "@/lib/plugins/slot-registry";
import { appQueryClient } from "@/lib/query-client";
import { fetchingTaskOutcome, readyTaskOutcome } from "@/lib/task-outcome";
import { CanvasAssistantSidebar } from "@/pages/canvas/canvas-assistant-sidebar";
import { useCanvasDeliveryReviewPanel } from "@/pages/canvas/canvas-workbench-assistant";
import { useCanvasAssistant } from "@/pages/canvas/use-canvas-assistant";
import { configureApiRuntime } from "@/services/api/request";
import { hydrateModelConfig } from "@/services/model-config-repository";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import "@/styles/theme-tokens.css";
import "@/styles/globals/foundation/semantic-tokens.css";
import "@/styles/globals/foundation/component-tokens-and-base.css";

const params = new URLSearchParams(location.search);
const theme = canvasThemes[params.has("dark") ? "dark" : "light"];
const stream = params.has("stream");
const canvasId = params.has("media") ? "media" : params.has("live") ? "live" : stream ? "stream" : "canvas";
document.documentElement.classList.toggle("dark", params.has("dark"));
configureApiRuntime(location.origin + "/api", "fixture-desktop");
if (stream) await hydrateModelConfig();
contributeSlot("goal-progress-fixture", "canvas.sidePanel", {
    id: "fixture-panel", title: "测试插件", component: () => <p>插件任务面板</p>,
});

const fixtures = canvasId === "media" ? ["passed", "failed"].map(id => ({
    id, type: CanvasNodeType.Video, title: `样片 ${id}`, metadata: { taskId: `job-${id}`, taskOutcome: readyTaskOutcome() },
})) : [
    { id: "in-flight", type: CanvasNodeType.Image, title: "港口", metadata: { taskId: "job", taskOutcome: fetchingTaskOutcome() } },
    { id: "waiting", type: CanvasNodeType.Text, title: "审稿", metadata: { content: "原稿" } },
    { id: "script", type: CanvasNodeType.Text, title: "审稿", metadata: { content: "原稿" } },
    { id: "lookalike", type: CanvasNodeType.Text, title: "审稿", metadata: { content: "原稿" } },
];
const nodes: CanvasNodeData[] = fixtures.map((node, index) => ({ ...node, position: { x: 330, y: 50 + 96 * index }, width: 245, height: 62 }));

function Harness() {
    const assistant = useCanvasAssistant({ canvasId, initialOpen: stream });
    const [selected, setSelected] = useState("lookalike");
    const { panel, taskDiscussion, onGoalTaskLocated, ...nodeActions } =
        useCanvasDeliveryReviewPanel(canvasId, assistant, nodes, true, () => assistant.setOpen(true));
    return <main style={{ position: "relative", height: "100vh" }}>
        {stream ? <button type="button" style={{ position: "absolute", right: 0 }}
            onClick={() => void assistant.send("制作开场素材", [], [], { agentMode: "super" })}>启动测试回合</button> : null}
        {assistant.open ? <CanvasAssistantSidebar assistant={assistant} canvasTitle="短片画布" dockable={false} readOnly={false}
            taskDiscussion={taskDiscussion} onGoalTaskLocated={onGoalTaskLocated}
            selectedNodeIds={[selected]} references={[]} onLocateNodes={ids => setSelected(ids[0])}
            onRunProposal={() => {}} onOpenModelSettings={() => {}} /> : null}
        <CanvasNodeActionContext.Provider value={nodeActions}>
            <div data-fixture-viewport="" data-selection={selected} style={{ position: "absolute", transform: "translate(47px, 36px) scale(1.11)" }}>
                {nodes.map(node => <div key={node.id} data-fixture-node={node.id} onMouseDown={() => setSelected(node.id)}
                    style={{ position: "absolute", left: node.position.x, top: node.position.y, width: node.width, height: node.height }}>
                    <NodeExternalHeader node={node} scale={1.11} active={node.id === selected} editable={false} editing={false} draft=""
                        theme={theme} dimensionLabel={null} onDraftChange={() => {}} onEdit={() => {}} onCommit={() => {}} onCancel={() => {}} />
                </div>)}
            </div>
        </CanvasNodeActionContext.Provider>
        {panel}
    </main>;
}

createRoot(document.getElementById("root")!).render(<MemoryRouter><QueryClientProvider client={appQueryClient}><App><Harness /></App></QueryClientProvider></MemoryRouter>);
