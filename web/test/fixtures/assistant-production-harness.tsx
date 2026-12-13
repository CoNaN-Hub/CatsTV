import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { useEffect, useRef, useState } from "react";
import { App } from "antd";
import { QueryClientProvider } from "@tanstack/react-query";
import { appQueryClient } from "@/lib/query-client";
import { useCanvasAssistant, useCanvasAssistantDockable } from "@/pages/canvas/use-canvas-assistant";
import { CanvasAssistantSidebar } from "@/pages/canvas/canvas-assistant-sidebar";
import { hydrateModelConfig } from "@/services/model-config-repository";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { readAssistantInputDraft } from "@/services/assistant-attachments";

await hydrateModelConfig();
const observeLive = new URLSearchParams(location.search).has("observe-live");
function Harness() {
    const [visible, setVisible] = useState(true);
    const assistant = useCanvasAssistant({ canvasId: "production-test" });
    const currentPlan = useRef(assistant.plan);
    currentPlan.current = assistant.plan;
    const shell = useRef<HTMLDivElement>(null);
    const dockable = useCanvasAssistantDockable(shell);
    const [nodes, setNodes] = useState<CanvasNodeData[]>([
        { id: "original", type: CanvasNodeType.Text, title: "原始文案", position: { x: 0, y: 0 }, width: 100, height: 100, metadata: {} },
        { id: "result", type: CanvasNodeType.Image, title: "雨夜街角首帧", position: { x: 0, y: 0 }, width: 100, height: 100,
            metadata: { taskId: "task", taskClientOperationId: "proposal:p1:source", taskStatus: "running", status: "loading" } },
    ]);
    useEffect(() => {
        assistant.markProposalHandled("p1");
        Object.assign(window, { productionFixture: {
            finish: () => setNodes(current => current.map(node => node.id === "result"
                ? { ...node, metadata: { ...node.metadata, taskStatus: "succeeded", status: "success", storageKey: "resource:fixture" } } : node)),
            refresh: () => assistant.reloadHistory(),
            plan: () => currentPlan.current,
            draft: () => readAssistantInputDraft("production-test"),
            show: (next: boolean) => setVisible(next),
        } });
    }, []);
    return <App><div ref={shell} style={{ position: "relative", height: "100vh", display: "flex" }}>
        {visible ? <CanvasAssistantSidebar assistant={assistant} nodes={nodes} canvasTitle="双镜头创作验收（测试数据）" dockable={dockable} readOnly={false} selectedNodeIds={["original"]} references={[]}
            onLocateNodes={() => {}} onRunProposal={() => {}} onOpenModelSettings={() => {}} /> : null}
        {observeLive ? <button type="button" style={{ position: "absolute", right: 0, top: 0 }}
            onClick={() => void assistant.send("开始实时制作", [])}>开始实时制作</button> : null}
    </div></App>;
}
createRoot(document.getElementById("root")!).render(<MemoryRouter><QueryClientProvider client={appQueryClient}><Harness /></QueryClientProvider></MemoryRouter>);
