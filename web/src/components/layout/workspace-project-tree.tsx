import { App, Input, Tooltip } from "antd";
import { Folder, FolderOpen, Hash, LayoutGrid, Plus, Trash2 } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useMatch, useNavigate } from "react-router";

import { CanvasDeleteConfirmation } from "@/components/canvas/canvas-delete-confirmation";
import { AppModal } from "@/components/ui/product/app-modal";
import { setCanvasDispatchRoute } from "@/lib/canvas/canvas-dispatch-route";
import { canvasWorkspaceProjectId, listCanvasWorkspaceProjectRoots } from "@/lib/canvas/canvas-workspace-project";
import { preloadWorkspaceRoute } from "@/lib/workspace-route-modules";
import { createWorkspaceCanvasProject, deleteWorkspaceCanvasProjects } from "@/services/workspace-project-repository";
import { useInterfaceLanguage } from "@/stores/use-interface-language";
import { useCanvasStore, type CanvasProject } from "@/stores/canvas/use-canvas-store";
import { WorkspaceCanvasEditDialog, WorkspaceCanvasMenu, type CanvasAction } from "./workspace-canvas-menu";

function canvasPath(id: string) {
    return `/canvas/${encodeURIComponent(id)}`;
}

function compareCanvases(left: CanvasProject, right: CanvasProject, rootId: string) {
    if (left.id === rootId) return -1;
    if (right.id === rootId) return 1;
    return left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id);
}

export function WorkspaceProjectTree({ onNavigate }: { onNavigate: () => void }) {
    const { message } = App.useApp();
    const english = useInterfaceLanguage(state => state.language === "en-US");
    const projectsLabel = english ? "Projects" : "项目";
    const newProjectLabel = english ? "New project" : "新建项目";
    const allProjectsLabel = english ? "All canvas projects" : "全部 Canvas 项目";
    const { search } = useLocation();
    const currentCanvasId = useMatch("/canvas/:id")?.params.id;
    const canvasSearch = setCanvasDispatchRoute(new URLSearchParams(search)).toString();
    const navigate = useNavigate();
    const projects = useCanvasStore((state) => state.projects);
    const [expanded, setExpanded] = useState<Record<string, boolean>>({});
    const [newProject, setNewProject] = useState(false);
    const [title, setTitle] = useState("");
    const [creatingId, setCreatingId] = useState<string | null>(null);
    const [action, setAction] = useState<CanvasAction | null>(null);
    const currentCanvasIdRef = useRef(currentCanvasId);
    const pending = useRef(false);

    useLayoutEffect(() => {
        currentCanvasIdRef.current = currentCanvasId;
    }, [currentCanvasId]);

    const groups = useMemo(() => {
        const canvases = new Map<string, CanvasProject[]>();
        for (const canvas of projects) {
            const key = canvasWorkspaceProjectId(canvas);
            const group = canvases.get(key);
            if (group) group.push(canvas);
            else canvases.set(key, [canvas]);
        }
        return listCanvasWorkspaceProjectRoots(projects)
            .map((root) => {
                const id = canvasWorkspaceProjectId(root);
                const items = canvases.get(id) ?? [];
                const updatedAt = items.reduce((latest, canvas) => canvas.updatedAt > latest ? canvas.updatedAt : latest, root.updatedAt);
                return { id, root, updatedAt, items: items.sort((a, b) => compareCanvases(a, b, root.id)) };
            })
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
    }, [projects]);

    const [deleteGroupId, setDeleteGroupId] = useState<string | null>(null);
    const deletingGroup = groups.find(group => group.id === deleteGroupId);
    const confirmDeleteProject = async () => {
        if (!deletingGroup) return;
        const ids = deletingGroup.items.map(canvas => canvas.id);
        try {
            await deleteWorkspaceCanvasProjects(ids);
            message.success(english ? "Project deleted" : "项目已删除");
        } finally {
            const active = currentCanvasIdRef.current;
            if (active && ids.includes(active) && !useCanvasStore.getState().projects.some(canvas => canvas.id === active)) {
                onNavigate();
                navigate("/canvas", { replace: true });
            }
        }
    };

    const createProject = async (group?: { id: string; root: CanvasProject }) => {
        const name = group ? "未命名画布" : title.trim();
        if (!name || pending.current) return;
        pending.current = true;
        setCreatingId(group?.id ?? "");
        try {
            const { id } = await createWorkspaceCanvasProject(name, group?.root.projectId, undefined, group?.id);
            setNewProject(false);
            setExpanded((current) => ({ ...current, [group?.id ?? id]: true }));
            onNavigate();
            navigate(canvasPath(id));
        } catch (error) {
            message.error(error instanceof Error ? error.message : group ? "新建画布失败" : "新建项目失败");
        } finally {
            pending.current = false;
            setCreatingId(null);
        }
    };

    const confirmDeleteCanvas = async () => {
        if (action?.kind !== "delete") return;
        const { id, groupId } = action;
        await deleteWorkspaceCanvasProjects([id]);
        if (currentCanvasIdRef.current === id) {
            const next = useCanvasStore.getState().projects
                .filter((canvas) => canvasWorkspaceProjectId(canvas) === groupId)
                .sort((a, b) => compareCanvases(a, b, groupId))[0];
            onNavigate();
            navigate(next ? canvasPath(next.id) : "/canvas", { replace: true });
        }
        message.success("画布已删除");
    };

    return (
        <section className="workspace-project-tree" aria-label={projectsLabel}>
            <header className="workspace-project-tree-heading">
                <span>{projectsLabel}</span>
                <div>
                    <Tooltip title={newProjectLabel}><button type="button" aria-label={newProjectLabel} onClick={() => { setTitle(""); setNewProject(true); }}><Plus size={16} aria-hidden /></button></Tooltip>
                    <Tooltip title={allProjectsLabel}><Link to="/project" aria-label={allProjectsLabel} onClick={onNavigate}><LayoutGrid size={15} aria-hidden /></Link></Tooltip>
                </div>
            </header>
            <ul className="workspace-project-tree-list">
                {groups.map((group) => {
                    const label = group.root.title || "未命名项目";
                    const containsCurrentCanvas = group.items.some((canvas) => canvas.id === currentCanvasId);
                    const open = expanded[group.id] ?? containsCurrentCanvas;
                    return (
                        <li key={group.id}>
                            <div className="workspace-project-tree-row">
                                <button type="button" title={label} aria-expanded={open}
                                    onClick={() => setExpanded((current) => ({ ...current, [group.id]: !open }))}>
                                    {open ? <FolderOpen size={16} aria-hidden /> : <Folder size={16} aria-hidden />}
                                    <span>{label}</span>
                                </button>
                                <Tooltip title={english ? "New canvas" : "新建画布"}>
                                    <button type="button" className="workspace-project-tree-add" aria-label={english ? `New canvas in ${label}` : `在${label}中新建画布`}
                                        aria-busy={creatingId === group.id} disabled={creatingId !== null} onClick={() => void createProject(group)}><Plus size={16} aria-hidden /></button>
                                </Tooltip>
                                <Tooltip title={english ? "Delete project" : "删除项目"}>
                                    <button type="button" className="workspace-project-tree-delete" aria-label={english ? `Delete project: ${label}` : `删除项目：${label}`}
                                        disabled={creatingId !== null} onClick={() => setDeleteGroupId(group.id)}><Trash2 size={15} aria-hidden /></button>
                                </Tooltip>
                            </div>
                            {open ? <ul className="workspace-project-tree-canvases">
                                {group.items.map(canvas => {
                                    const current = canvas.id === currentCanvasId;
                                    const pathname = canvasPath(canvas.id);
                                    const title = canvas.canvasTitle || (canvas.id === group.id ? "画布 1" : canvas.title) || "未命名画布";
                                    return <li key={canvas.id} className="workspace-project-tree-canvas-row">
                                        <Link to={{ pathname, search: current ? canvasSearch : "" }} title={title}
                                            aria-current={current ? "page" : undefined} preventScrollReset
                                            onFocus={() => preloadWorkspaceRoute(pathname)} onPointerEnter={() => preloadWorkspaceRoute(pathname)}
                                            onClick={onNavigate}>
                                            <Hash size={14} aria-hidden /><span>{title}</span>
                                        </Link>
                                        <WorkspaceCanvasMenu id={canvas.id} groupId={group.id} title={title} onAction={setAction} />
                                    </li>;
                                })}
                            </ul> : null}
                        </li>
                    );
                })}
            </ul>
            <AppModal open={newProject} title={newProjectLabel} okText={english ? "Create" : "新建"} cancelText={english ? "Cancel" : "取消"} width={376}
                confirmLoading={creatingId === ""} okButtonProps={{ disabled: !title.trim() || creatingId !== null }}
                onOk={() => void createProject()} onCancel={() => { if (creatingId !== "") setNewProject(false); }}>
                <Input autoFocus aria-label={english ? "Project name" : "项目名称"} placeholder={english ? "Enter project name" : "输入项目名称"} value={title} maxLength={100}
                    onChange={(event) => setTitle(event.target.value)} onPressEnter={() => void createProject()} />
            </AppModal>
            {deletingGroup && <CanvasDeleteConfirmation title={english ? "Delete project?" : "删除项目？"}
                description={english
                    ? `Delete “${deletingGroup.root.title || "Untitled project"}” and all canvases inside it (${deletingGroup.items.length}), including their nodes and connections?`
                    : `将删除项目「${deletingGroup.root.title || "未命名项目"}」及其中的全部 ${deletingGroup.items.length} 个画布，节点和连线也会一起移除。`}
                onConfirm={confirmDeleteProject} onCancel={() => setDeleteGroupId(null)} />}
            {action?.kind === "delete" ? <CanvasDeleteConfirmation title="删除画布？"
                description={`将删除「${action.title}」，里面的节点和连线也会一起移除。`}
                onConfirm={confirmDeleteCanvas} onCancel={() => setAction(null)} />
                : action ? <WorkspaceCanvasEditDialog action={action} groups={groups} onClose={() => setAction(null)}
                    onMoved={id => setExpanded(current => ({ ...current, [id]: true }))} /> : null}
        </section>
    );
}
