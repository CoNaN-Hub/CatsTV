import { nanoid } from "nanoid";

import { canvasWorkspaceProjectId, listCanvasWorkspaceProjectCanvases, listCanvasWorkspaceProjectRoots } from "@/lib/canvas/canvas-workspace-project";
import { persistCanvasDocument, syncLocalCanvasProjectToBackend } from "@/services/local-workspace-repository";
import { loadCanvasProjectForEditing } from "@/services/local-workspace-sync";
import { isLocalWorkspaceMode } from "@/services/workspace-mode";
import { flushCanvasStorePersistence, useCanvasStore, type CanvasProject } from "@/stores/canvas/use-canvas-store";

export type LiveCanvasContent = Pick<CanvasProject, "nodes" | "connections" | "chatSessions" | "activeChatId" | "viewport">;

const liveEditors = new Map<string, () => LiveCanvasContent>();

// 侧栏位于编辑器外。按画布 ID 读取尚未自动保存的内容，切换页面后释放引用。
export function registerLiveCanvasReader(id: string, read: () => LiveCanvasContent) {
    liveEditors.set(id, read);
    return () => {
        if (liveEditors.get(id) === read) liveEditors.delete(id);
    };
}

async function requireCanvas(id: string) {
    const canvas = useCanvasStore.getState().openProject(id);
    if (canvas?.summaryOnly) await loadCanvasProjectForEditing(id);
    const loaded = useCanvasStore.getState().openProject(id);
    if (!loaded || loaded.summaryOnly) throw new Error("画布不存在或读取未完成");
    return loaded;
}

export async function renameWorkspaceCanvas(id: string, name: string) {
    const canvasTitle = name.trim();
    if (!canvasTitle) throw new Error("请输入画布名称");
    await requireCanvas(id);
    await persistCanvasDocument(id, { canvasTitle });
}

export async function renameCanvasWorkspace(id: string, name: string) {
    // 原首画布可能已移出或被删除，逻辑分组 ID 不一定是当前项目的首画布 ID。
    const [root] = listCanvasWorkspaceProjectCanvases(useCanvasStore.getState().projects, id);
    if (!root) throw new Error("项目不存在");
    await requireCanvas(root.id);
    const [current] = listCanvasWorkspaceProjectCanvases(useCanvasStore.getState().projects, id);
    if (current?.id !== root.id) throw new Error("项目已变更，请重试");
    await persistCanvasDocument(root.id, { title: name.trim() });
}

function canvasCopySnapshot(canvas: CanvasProject, fallbackTitle: string) {
    const read = liveEditors.get(canvas.id);
    return {
        ...canvas,
        ...read?.(),
        canvasTitle: `${canvas.canvasTitle?.trim() || fallbackTitle} 副本`,
        createdAt: new Date().toISOString(),
    };
}

export async function duplicateWorkspaceCanvas(id: string, fallbackTitle: string) {
    const canvas = await requireCanvas(id);
    const copy = canvasCopySnapshot(canvas, fallbackTitle);
    const copyId = useCanvasStore.getState().importProject(copy, canvasWorkspaceProjectId(canvas));
    if (isLocalWorkspaceMode()) await syncLocalCanvasProjectToBackend(copyId);
    else await flushCanvasStorePersistence();
    return copyId;
}

export type CanvasDestination = { groupId: string } | { newProjectTitle: string };

function planWorkspaceCanvasMove(projects: readonly CanvasProject[], id: string, destination: CanvasDestination) {
    const canvas = projects.find(item => item.id === id);
    if (!canvas) throw new Error("画布不存在或已被删除");
    const origin = canvasWorkspaceProjectId(canvas);
    const target = "groupId" in destination
        ? listCanvasWorkspaceProjectRoots(projects).find(item => canvasWorkspaceProjectId(item) === destination.groupId)
        : undefined;
    if ("groupId" in destination && !target) throw new Error("目标项目已不存在");
    const workspaceProjectId = target ? canvasWorkspaceProjectId(target) : nanoid();
    if (workspaceProjectId === origin) throw new Error("该画布已在目标项目中");
    const title = "newProjectTitle" in destination ? destination.newProjectTitle.trim() : target?.title || "未命名项目";
    if (!title) throw new Error("请输入项目名称");

    const [root, next] = listCanvasWorkspaceProjectCanvases(projects, id);
    // 旧数据的项目名只存于首画布 title，其他画布可能以 title 存放自己的名称。
    const successor = root.id === id && next && next.title !== root.title
        ? { id: next.id, patch: { title: root.title, canvasTitle: next.canvasTitle || next.title || "未命名画布" } }
        : undefined;
    const canvasTitle = canvas.canvasTitle || (canvas.id === origin ? "画布 1" : canvas.title) || "未命名画布";
    // projectId 是制作项目和任务的归属，移动画布只变更工作区分组。
    return { successor, patch: { title, canvasTitle, workspaceProjectId } };
}

export async function moveWorkspaceCanvas(id: string, destination: CanvasDestination) {
    await requireCanvas(id);
    const { successor, patch } = planWorkspaceCanvasMove(useCanvasStore.getState().projects, id, destination);
    if (successor) {
        await requireCanvas(successor.id);
        const fresh = planWorkspaceCanvasMove(useCanvasStore.getState().projects, id, destination);
        if (fresh.successor?.id !== successor.id) throw new Error("项目已变更，请重试");
        await persistCanvasDocument(successor.id, fresh.successor.patch);
    }
    await persistCanvasDocument(id, patch);
    return patch.workspaceProjectId;
}
