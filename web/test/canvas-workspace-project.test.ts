import { describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";

import * as repository from "@/services/local-workspace-repository";
import { duplicateWorkspaceCanvas, moveWorkspaceCanvas, registerLiveCanvasReader, renameCanvasWorkspace, renameWorkspaceCanvas } from "@/services/workspace-canvas-operations";
import { useCanvasStore, withCanvasStorePersistenceSuppressed } from "@/stores/canvas/use-canvas-store";
import { readStyleSheet } from "./helpers/app-styles";

const workspaceProject = await import("@/lib/canvas/canvas-workspace-project").catch(() => ({}));

type CanvasRecord = {
    id: string;
    title: string;
    createdAt: string;
    updatedAt: string;
    workspaceProjectId?: string;
};

const canvas = (id: string, createdAt: string, workspaceProjectId?: string): CanvasRecord => ({
    id,
    title: id,
    createdAt,
    updatedAt: createdAt,
    workspaceProjectId,
});

describe("canvas workspace project grouping", () => {
    test("treats every legacy canvas as its own project", () => {
        expect(typeof workspaceProject.canvasWorkspaceProjectId).toBe("function");
        expect(typeof workspaceProject.listCanvasWorkspaceProjectRoots).toBe("function");
        if (!("canvasWorkspaceProjectId" in workspaceProject) || !("listCanvasWorkspaceProjectRoots" in workspaceProject)) return;
        const legacyA = canvas("legacy-a", "2026-01-01T00:00:00.000Z");
        const legacyB = canvas("legacy-b", "2026-01-02T00:00:00.000Z");

        expect(workspaceProject.canvasWorkspaceProjectId(legacyA)).toBe("legacy-a");
        expect(workspaceProject.listCanvasWorkspaceProjectRoots([legacyA, legacyB]).map((item) => item.id)).toEqual(["legacy-a", "legacy-b"]);
    });

    test("lists only canvases belonging to the current project in stable creation order", () => {
        expect(typeof workspaceProject.listCanvasWorkspaceProjectCanvases).toBe("function");
        expect(typeof workspaceProject.listCanvasWorkspaceProjectRoots).toBe("function");
        if (!("listCanvasWorkspaceProjectCanvases" in workspaceProject) || !("listCanvasWorkspaceProjectRoots" in workspaceProject)) return;
        const root = canvas("project-a", "2026-01-01T00:00:00.000Z", "project-a");
        const second = canvas("canvas-a2", "2026-01-02T00:00:00.000Z", "project-a");
        const other = canvas("project-b", "2026-01-03T00:00:00.000Z", "project-b");

        expect(workspaceProject.listCanvasWorkspaceProjectCanvases([second, other, root], second.id).map((item) => item.id)).toEqual(["project-a", "canvas-a2"]);
        expect(workspaceProject.listCanvasWorkspaceProjectRoots([second, other, root]).map((item) => item.id)).toEqual(["project-a", "project-b"]);
    });

    test("expands selected project roots to all of their canvas ids", () => {
        expect(typeof workspaceProject.canvasIdsForWorkspaceProjects).toBe("function");
        if (!("canvasIdsForWorkspaceProjects" in workspaceProject)) return;
        const root = canvas("project-a", "2026-01-01T00:00:00.000Z", "project-a");
        const second = canvas("canvas-a2", "2026-01-02T00:00:00.000Z", "project-a");
        const other = canvas("project-b", "2026-01-03T00:00:00.000Z", "project-b");

        expect(workspaceProject.canvasIdsForWorkspaceProjects([root, second, other], [root.id])).toEqual(["project-a", "canvas-a2"]);
        if ("resolveWorkspaceExportCanvasIds" in workspaceProject && typeof workspaceProject.resolveWorkspaceExportCanvasIds === "function") {
            expect(workspaceProject.resolveWorkspaceExportCanvasIds([root, second, other], [root.id, "missing-id"])).toEqual(["project-a", "canvas-a2", "missing-id"]);
            expect(workspaceProject.resolveWorkspaceExportCanvasIds([root, second, other], [second.id], { singleCanvasOnly: true })).toEqual(["canvas-a2"]);
        }
    });

    test("creates a root canvas for a new project and lets child canvases inherit that project", () => {
        const previousProjects = useCanvasStore.getState().projects;
        try {
            let rootId = "";
            let childId = "";
            withCanvasStorePersistenceSuppressed(() => {
                useCanvasStore.setState({ projects: [] });
                const createProject = useCanvasStore.getState().createProject as (title?: string, projectId?: string, workspaceProjectId?: string) => string;
                rootId = createProject("测试项目");
                childId = createProject("未命名画布", undefined, rootId);
            });
            const created = useCanvasStore.getState().projects;
            expect(created.find((item) => item.id === rootId)?.workspaceProjectId).toBe(rootId);
            expect(created.find((item) => item.id === childId)?.workspaceProjectId).toBe(rootId);
        } finally {
            withCanvasStorePersistenceSuppressed(() => useCanvasStore.setState({ projects: previousProjects }));
        }
    });

    test("wires the editor menu and project library through the project boundary", () => {
        const editor = readFileSync(new URL("../src/pages/canvas/project.tsx", import.meta.url), "utf8");
        const lifecycle = readFileSync(new URL("../src/pages/canvas/use-canvas-project-lifecycle.ts", import.meta.url), "utf8");
        const library = readFileSync(new URL("../src/pages/canvas/index.tsx", import.meta.url), "utf8");

        expect(editor).toContain("listCanvasWorkspaceProjectCanvases(storedCanvasProjects, projectId)");
        expect(lifecycle).toContain("canvasWorkspaceProjectId(currentProject)");
        expect(library).toContain("listCanvasWorkspaceProjectRoots(localProjects)");
        expect(library).toContain("canvasIdsForWorkspaceProjects(localProjects, selectedIds)");
    });

    test("moving the first canvas preserves both project names, its domain and the other canvas title", async () => {
        const store = useCanvasStore.getState();
        const persist = spyOn(repository, "persistCanvasDocument").mockImplementation(async (id, patch) => {
            withCanvasStorePersistenceSuppressed(() => store.updateProject(id, patch));
        });
        try {
            const [first, child, target] = withCanvasStorePersistenceSuppressed(() => {
                useCanvasStore.setState({ projects: [] });
                const first = store.createProject("场景", "domain-a");
                const child = store.createProject("空镜", "domain-a", first);
                const target = store.createProject("宣传", "domain-b");
                return [first, child, target];
            });
            await renameWorkspaceCanvas(first, "  外景  ");
            expect(store.openProject(first)).toMatchObject({ title: "场景", canvasTitle: "外景" });
            await moveWorkspaceCanvas(first, { groupId: target });
            expect(store.openProject(first)).toMatchObject({ workspaceProjectId: target, projectId: "domain-a", canvasTitle: "外景" });
            expect(store.openProject(child)).toMatchObject({ workspaceProjectId: first, title: "场景", canvasTitle: "空镜" });
            await renameCanvasWorkspace(child, "场景二");
            expect(store.openProject(child)?.title).toBe("场景二");
            expect(store.openProject(target)?.title).toBe("宣传");
            expect(store.openProject(first)?.title).toBe("宣传");
            await expect(moveWorkspaceCanvas(first, { groupId: "missing" })).rejects.toThrow("目标项目");
            await expect(moveWorkspaceCanvas(first, { groupId: target })).rejects.toThrow("该画布已在目标项目中");
            const groupId = await moveWorkspaceCanvas(first, { newProjectTitle: "拍摄" });
            expect(groupId).not.toBe(first);
            expect(store.openProject(first)).toMatchObject({ title: "拍摄", workspaceProjectId: groupId, canvasTitle: "外景" });
        } finally {
            persist.mockRestore();
            withCanvasStorePersistenceSuppressed(() => useCanvasStore.setState({ projects: store.projects }));
        }
    });

    test("duplicates the selected canvas name and complete content inside the same workspace project", () => {
        const previousProjects = useCanvasStore.getState().projects;
        try {
            let rootId = "";
            let copyId = "";
            withCanvasStorePersistenceSuppressed(() => {
                useCanvasStore.setState({ projects: [] });
                rootId = useCanvasStore.getState().createProject("画布 1");
                useCanvasStore.getState().updateProject(rootId, {
                    canvasTitle: "分镜画布",
                    nodes: [{ id: "node-1", type: "text", x: 40, y: 80, width: 320, height: 180, content: "原画布节点" }] as never,
                    connections: [{ id: "connection-1", sourceNodeId: "node-1", targetNodeId: "node-2" }] as never,
                    viewport: { x: 120, y: -40, k: 1.25 },
                    timeline: { id: "timeline-1", tracks: [] } as never,
                });
                const root = useCanvasStore.getState().openProject(rootId)!;
                copyId = useCanvasStore.getState().importProject({ ...root, canvasTitle: "分镜画布 副本" }, rootId);
            });

            const projectCanvases = workspaceProject.listCanvasWorkspaceProjectCanvases?.(useCanvasStore.getState().projects, copyId) || [];
            const root = projectCanvases.find((item) => item.id === rootId);
            const copy = projectCanvases.find((item) => item.id === copyId);
            expect(projectCanvases.map((item) => item.id)).toEqual([rootId, copyId]);
            expect(copy?.workspaceProjectId).toBe(rootId);
            expect(copy?.canvasTitle).toBe("分镜画布 副本");
            expect(copy?.nodes).toEqual(root?.nodes);
            expect(copy?.connections).toEqual(root?.connections);
            expect(copy?.viewport).toEqual(root?.viewport);
            expect(copy?.timeline).toEqual(root?.timeline);
            expect(copy?.nodes).not.toBe(root?.nodes);
            expect(copy?.connections).not.toBe(root?.connections);
            expect(copy?.timeline).not.toBe(root?.timeline);
        } finally {
            withCanvasStorePersistenceSuppressed(() => useCanvasStore.setState({ projects: previousProjects }));
        }
    });

    test("copy persists the active editor’s latest media, connections and viewport only for that canvas", async () => {
        const store = useCanvasStore.getState();
        const sync = spyOn(repository, "syncLocalCanvasProjectToBackend").mockResolvedValue();
        const id = withCanvasStorePersistenceSuppressed(() => {
            useCanvasStore.setState({
                projects: [],
                importProject: (source, group) => withCanvasStorePersistenceSuppressed(() => store.importProject(source, group)),
            });
            return store.createProject("场景");
        });
        const live = {
            nodes: [{ id: "a", type: "image", metadata: { storageKey: "test.png" } }, { id: "b", type: "video" }] as never,
            connections: [{ id: "link", sourceNodeId: "a", targetNodeId: "b" }] as never,
            chatSessions: [], activeChatId: null, viewport: { x: 20, y: 32, k: 0.5 },
        };
        const release = registerLiveCanvasReader(id, () => live);
        try {
            const copyId = await duplicateWorkspaceCanvas(id, "画布 1");
            expect(sync).toHaveBeenCalledWith(copyId);
            const copy = store.openProject(copyId)!;
            expect(copy).toMatchObject({ ...live, canvasTitle: "画布 1 副本", workspaceProjectId: id });
            expect(copy.nodes).not.toBe(live.nodes);
            expect(store.openProject(id)?.nodes).toEqual([]);
            release();
            const savedOnly = await duplicateWorkspaceCanvas(id, "画布 1");
            expect(store.openProject(savedOnly)?.nodes).toEqual([]);
        } finally {
            release();
            sync.mockRestore();
            withCanvasStorePersistenceSuppressed(() => useCanvasStore.setState({ projects: store.projects, importProject: store.importProject }));
        }
    });

    test("exposes the four canvas-level actions from every switcher item", () => {
        const topBar = readFileSync(new URL("../src/pages/canvas/canvas-project-top-bar.tsx", import.meta.url), "utf8");
        const editor = readFileSync(new URL("../src/pages/canvas/project.tsx", import.meta.url), "utf8");

        expect(topBar).toContain("在新窗口打开");
        expect(topBar).toContain("重命名画布");
        expect(topBar).toContain("复制画布");
        expect(topBar).toContain("删除画布");
        expect(topBar).toContain("onOpenCanvasInNewWindow");
        expect(topBar).toContain("onRenameCanvas");
        expect(topBar).toContain("onDuplicateCanvas");
        expect(topBar).toContain("onDeleteCanvas");
        expect(editor).toContain("onOpenCanvasInNewWindow=");
        expect(editor).toContain("onRenameCanvas=");
        expect(editor).toContain("onDuplicateCanvas=");
        expect(editor).toContain("onDeleteCanvas=");
    });

    test("matches the LibTV canvas switcher hierarchy and hover affordance", () => {
        const topBar = readFileSync(new URL("../src/pages/canvas/canvas-project-top-bar.tsx", import.meta.url), "utf8");
        const styles = readStyleSheet("../src/styles/globals.css");

        expect(topBar).not.toContain('label: <Link to="/canvas">画布列表</Link>');
        expect(topBar).toContain('className="canvas-topbar-canvas-menu-panel"');
        expect(topBar).toContain('aria-label="新建画布"');
        expect(topBar).toContain("canvas-topbar-canvas-menu-check");
        expect(topBar).toContain("canvas-topbar-canvas-menu-more");
        expect(styles).toContain(".canvas-topbar-canvas-menu-row:hover .canvas-topbar-canvas-menu-more");
        expect(styles).toContain(".canvas-topbar-canvas-menu-row:hover .canvas-topbar-canvas-menu-check");
    });

    test("renames a canvas inline without opening a modal", () => {
        const topBar = readFileSync(new URL("../src/pages/canvas/canvas-project-top-bar.tsx", import.meta.url), "utf8");

        expect(topBar).not.toContain("<Modal\n                open={Boolean(renameCanvas)}");
        expect(topBar).toContain('className="canvas-topbar-canvas-menu-rename-input"');
        expect(topBar).toContain("onBlur={() => void commitCanvasRename()}");
        expect(topBar).toContain('if (event.key === "Escape") cancelCanvasRename();');
        expect(topBar).toContain("setCanvasMenuOpen(true)");
    });
});

test("画布和整个项目的副本均隔离未完成的渠道请求，并保留已完成素材的来源", async () => {
    const { duplicateWorkspaceCanvasProject } = await import("@/services/workspace-project-repository");
    const store = useCanvasStore.getState();
    const finished = { id: "done", kind: "image", state: "completed", provider: "pippit", sourceMedia: "" };
    const nodes = [
        { id: "still", type: "image", metadata: { storageKey: "resource:still", nativeCreation: finished } },
        { id: "movie", type: "video", metadata: { prompt: "云海", nativeCreation: { ...finished, id: "run", kind: "video",
            state: "submitting", request: { prompt: "绝不重发" }, needsConfirmation: true } } },
    ];
    const source = { ...canvas("workspace", "2026-01-01", "workspace"), title: "测试", nodes, connections: [], chatSessions: [] };
    const second = { ...source, id: "another-canvas" };
    const check = (copy: typeof nodes) => {
        expect(copy[0]?.metadata?.nativeCreation).toEqual(finished);
        expect(copy[1]?.metadata?.nativeCreation).toBeUndefined();
        expect(copy[1]?.metadata?.prompt).toBe("云海");
        expect(nodes[1]?.metadata?.nativeCreation?.request?.prompt).toBe("绝不重发");
    };
    const begin = spyOn(repository, "beginLocalCanvasProject")
        .mockReturnValueOnce({ id: "new", saved: Promise.resolve() })
        .mockReturnValueOnce({ id: "another-new", saved: Promise.resolve() });
    try {
        const id = withCanvasStorePersistenceSuppressed(() => store.importProject(source as never));
        expect(store.openProject(id)?.workspaceProjectId).toBe(id);
        expect(id).not.toBe("workspace");
        check(store.openProject(id)!.nodes as never);
        const result = await duplicateWorkspaceCanvasProject([source, second] as never, { id: "workspace", title: "测试" });
        expect(result).toEqual({ workspaceProjectId: "new", count: 2 });
        expect(begin.mock.calls.map(call => call[3])).toEqual([undefined, "new"]);
        check(begin.mock.calls[0]![2]!.nodes as never);
    } finally {
        begin.mockRestore();
        withCanvasStorePersistenceSuppressed(() => useCanvasStore.setState({ projects: store.projects }));
    }
});
