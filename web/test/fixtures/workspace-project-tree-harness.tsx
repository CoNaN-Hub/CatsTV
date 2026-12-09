import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App, ConfigProvider } from "antd";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Link, useParams, Route, Routes } from "react-router";

import { WorkspaceProjectTree } from "@/components/layout/workspace-project-tree";
import { setActiveUserScope } from "@/lib/user-scope";
import { useCanvasHistoryStore } from "@/stores/canvas/use-canvas-history-store";
import { flushCanvasStorePersistence, useCanvasStore, type CanvasProject } from "@/stores/canvas/use-canvas-store";
import { CanvasNodeType } from "@/types/canvas";

const date = "2026-01-01T00:00:00Z";
const projects = [
    { id: "root", workspaceProjectId: "root", title: "测试项目", canvasTitle: "根画布", createdAt: date },
    { id: "sibling", workspaceProjectId: "root", title: "测试项目", canvasTitle: "同组画布", createdAt: "2026-01-02T00:00:00Z" },
    { id: "summary", workspaceProjectId: "root", title: "测试项目", canvasTitle: "摘要画布", createdAt: "2026-01-03T00:00:00Z", summaryOnly: true as const },
    { id: "solo", workspaceProjectId: "solo", title: "独立项目", canvasTitle: "独立画布", createdAt: date },
] satisfies Partial<CanvasProject>[];

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
setActiveUserScope("sidebar-delete-test");
await useCanvasStore.persist.rehydrate();
useCanvasStore.getState().replaceProjects(projects.map(project => ({
    revision: 1, nodes: [], connections: [], chatSessions: [], activeChatId: null, directorScenes: [],
    updatedAt: date, viewport: { x: 0, y: 0, k: 1 }, backgroundMode: "dots", showImageInfo: false,
    ...project,
})));
await flushCanvasStorePersistence();

function FixtureCanvas() {
    const { id } = useParams();
    const canvas = useCanvasStore(state => state.projects.find(project => project.id === id));
    if (!canvas) return null;
    return <main>
        <h1>{canvas.canvasTitle}</h1>
        <button type="button" onClick={() => useCanvasStore.getState().updateProject(canvas.id, {
            nodes: [{ id: "draft", title: "本地编辑", type: CanvasNodeType.Text, position: { x: 0, y: 0 }, width: 100, height: 100 }],
        })}>编辑测试画布</button>
        {canvas.nodes.map(node => <p key={node.id}>{node.title}</p>)}
    </main>;
}

function RecordedDeletion() {
    const history = useCanvasHistoryStore(state => state.deletedProjects);
    return <output aria-label="删除历史">{history.map(item => [item.id, ...(item.project?.nodes ?? []).map(node => node.title)].join(" ")).join(", ")}</output>;
}

createRoot(document.getElementById("root")!).render(
    <ConfigProvider theme={{ token: { motion: false } }} button={{ autoInsertSpace: false }}>
        <App>
            <QueryClientProvider client={queryClient}>
                <BrowserRouter>
                    <aside style={{ width: 236 }}><WorkspaceProjectTree onNavigate={() => undefined} /></aside>
                    <Routes>
                        <Route path="/canvas/:id" element={<FixtureCanvas />} />
                        <Route path="/canvas" element={<h1>画布库</h1>} />
                    </Routes>
                    <Link to="/canvas/solo">打开独立测试画布</Link>
                    <RecordedDeletion />
                </BrowserRouter>
            </QueryClientProvider>
        </App>
    </ConfigProvider>,
);
