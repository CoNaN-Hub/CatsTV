import { MessageSquare, RotateCw, Workflow } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { AgentAvatar } from "@/components/canvas/canvas-agent-avatar";
import { canvasGoalTaskAvatar } from "@/components/canvas/canvas-agent-motion";
import { useCanvasDispatchNavigation } from "@/hooks/use-canvas-dispatch-navigation";
import { getCanvasDispatchRoute, setCanvasDispatchRoute, type CanvasConversationRoute } from "@/lib/canvas/canvas-dispatch-route";
import { assistantGoalProjectsKey, listAssistantGoalProjects } from "@/services/api/agent-assistant";

type Props = {
    id: string;
    canvasId: string;
    canvasTitle: string;
    pathname: string;
    current: boolean;
    search: URLSearchParams;
    onNavigate: () => void;
};

export function WorkspaceCanvasConversations({ id, canvasId, canvasTitle, pathname, current, search, onNavigate }: Props) {
    const { links, loading, error, reload } = useCanvasDispatchNavigation(canvasId, current);
    const projects = useQuery({
        queryKey: assistantGoalProjectsKey(canvasId),
        queryFn: ({ signal }) => listAssistantGoalProjects(canvasId, signal),
        staleTime: 5000,
    });
    const active = current ? getCanvasDispatchRoute(search) : undefined;
    const to = (route: CanvasConversationRoute) => ({ pathname, search: setCanvasDispatchRoute(search, route).toString() });

    return <ul id={id} className="workspace-project-tree-conversations" aria-label={`${canvasTitle}的会话`}>
        <li>
            <Link to={to({ kind: "main" })} preventScrollReset className="workspace-project-tree-dispatch"
                aria-current={active?.kind === "main" ? "page" : undefined} aria-label={`${canvasTitle} · Super Agent`} onClick={onNavigate}>
                <MessageSquare size={15} aria-hidden /><span>Super Agent</span>
            </Link>
        </li>
        <li>
            <Link to={to({ kind: "hub" })} preventScrollReset className="workspace-project-tree-dispatch"
                aria-current={active?.kind === "hub" ? "page" : undefined} aria-label={`${canvasTitle} · 调度总台`}
                onClick={onNavigate}>
                <Workflow size={15} aria-hidden /><span>调度总台</span>
            </Link>
        </li>
        {projects.data?.flatMap(goal => goal.tasks.map(task => {
            const selected = active?.kind === "project-task" && active.goalId === goal.id && active.taskId === task.id;
            const state = task.status === "queued" ? "pending" : task.status;
            return <li key={JSON.stringify([goal.id, task.id])}>
                <Link to={to({ kind: "project-task", goalId: goal.id, taskId: task.id })} preventScrollReset
                    aria-current={selected ? "page" : undefined} title={task.title} onClick={onNavigate}>
                    <AgentAvatar role={canvasGoalTaskAvatar(task.kind)} state={state} live={task.status === "running"}
                        sourceTaskId={task.id} sourceProjectId={goal.id} /><span>{task.title}</span>
                </Link>
            </li>;
        }))}
        {links.map(link => {
            const { sessionId, turnId, taskId, title, role, status, live, receipts } = link;
            const selected = active?.kind === "task" && active.sessionId === sessionId &&
                active.taskId === taskId && (active.turnId === turnId || receipts.has(active.turnId));
            return <li key={JSON.stringify([sessionId, turnId, taskId])}>
                <Link to={to({ kind: "task", sessionId, turnId, taskId })} preventScrollReset
                    aria-current={selected ? "page" : undefined} title={title}
                    onClick={onNavigate}>
                    <AgentAvatar role={role} state={status} live={live} sourceTaskId={taskId} /><span>{title}</span>
                </Link>
            </li>;
        })}
        {error ? <li className="workspace-conversations-note">
            <button type="button" onClick={() => void reload()}><RotateCw size={12} aria-hidden />重新读取任务会话</button>
        </li> : !links.length && !projects.data?.length
            ? <li className="workspace-conversations-note">{loading || projects.isPending ? "正在读取任务会话…" : "暂无任务会话"}</li> : null}
    </ul>;
}
