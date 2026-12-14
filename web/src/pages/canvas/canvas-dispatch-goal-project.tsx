import { ProjectAgentAvatar } from "@/components/canvas/canvas-agent-avatar";
import { useMutation, useMutationState, useQueryClient } from "@tanstack/react-query";
import { Button } from "antd";
import { ChevronRight, Crosshair } from "lucide-react";
import { STORYBOARD_COLUMNS } from "@/lib/canvas/canvas-storyboard-columns";
import {
    assistantGoalProjectKey, assistantGoalProjectsKey, updateAssistantGoalTask,
    type AssistantGoalProject, type AssistantGoalTask,
} from "@/services/api/agent-assistant";
import { CanvasAssistantReply } from "./canvas-assistant-turn";
import { TaskSteering } from "./canvas-dispatch-task-steering";
import { GoalControls } from "./canvas-dispatch-management";
import { CanvasDispatchMediaOrder } from "./canvas-dispatch-media-order";

const statusLabels = { queued: "待执行", running: "进行中", completed: "已完成", failed: "未交付", blocked: "等待依赖" };
const actionLabels = { retry: "重试任务", cancel: "停止任务" };
const pendingLabels = { retry: "正在重试…", cancel: "正在停止…" };
type TaskAction = keyof typeof actionLabels;

function taskProgress(task: AssistantGoalTask, tasks: AssistantGoalTask[]) {
    const dependencies = (task.dependsOn ?? []).map(id => tasks.find(candidate => candidate.id === id));
    const waiting = dependencies.filter(dependency => dependency?.status !== "completed");
    const ready = task.status === "queued" && waiting.length === 0 && !task.mediaStatus;
    const awaitingDependencies = waiting.length > 0 && (task.status === "queued" || task.status === "blocked");
    const names = (tasks: (AssistantGoalTask | undefined)[]) => tasks.map(dependency => dependency?.title ?? "未找到的任务").join("、");
    const completed = dependencies.filter(dependency => dependency?.status === "completed");
    const supplements = waiting.filter(dependency => dependency && task.prerequisiteIds?.includes(dependency.id));
    const waitingForMaterials = task.status === "queued" && supplements.length > 0;
    const source = task.spawnDepth > 0 ? tasks.find(candidate => candidate.id === task.requestedByTaskId) : undefined;
    const recipient = task.replyAs ? tasks.find(candidate => candidate.id === task.replyAs) : undefined;
    const origin = source && recipient ? `「${source.title}」向「${recipient.title}」提问` : source ? `运行中补料 · 由「${source.title}」请求` : undefined;
    const relation = awaitingDependencies
        ? `等待${names(waiting)}${completed.length ? ` · 前置已完成 ${names(completed)}` : ""}`
        : dependencies.length ? `依赖${names(dependencies)}` : undefined;
    const mediaStage = task.status === "queued" && (task.mediaStatus === "pending" ? "等待确认生成" : task.mediaStatus === "submitted" ? "生成中" : undefined);
    const awaitingReply = supplements.find(item => item?.replyAs);
    const status = task.hasRevisionDraft && task.canRetry ? "原稿待返修" : task.offlineRetryAt ? "连接中断，等待自动重试" : mediaStage || (waitingForMaterials && awaitingReply && supplements.length === 1
        ? `等待答复：${tasks.find(item => item.id === awaitingReply.replyAs)?.title ?? awaitingReply.title}`
        : waitingForMaterials ? `等待补料：${names(supplements)}`
        : awaitingDependencies ? statusLabels.blocked : ready ? "可执行" : statusLabels[task.status]);
    return { ready, status, recipient, relation: waitingForMaterials && supplements.length === waiting.length && !completed.length ? undefined : relation, origin };
}

function mutationActor(actor: string, title?: string) {
    if (actor === "super_agent") return "Super Agent";
    if (actor === "user") return "用户";
    return title || (actor.startsWith("subagent:") ? `子 Agent ${actor.slice("subagent:".length)}` : "子 Agent");
}

export function CanvasDispatchGoalProject({ project, onTask, onAdjust, readOnly = false }: { readOnly?: boolean; project: AssistantGoalProject; onTask: (taskId: string) => void; onAdjust?: () => void }) {
    const rows = project.tasks.map(task => ({ task, ...taskProgress(task, project.tasks) }));
    const ready = rows.filter(row => row.ready).length;
    const retrying = rows.filter(row => row.task.offlineRetryAt).length;
    const running = rows.filter(row => row.task.status === "running" && !row.task.offlineRetryAt).length;
    const completed = rows.filter(row => row.task.status === "completed").length;
    const summary = [retrying > 0 && `${retrying} 项等待自动重试`, running > 0 && `${running} 项${running > 1 ? "并行" : ""}进行中`, ready > 0 && `${ready} 项${running + ready > 1 ? "可并行执行" : "可执行"}`].filter(Boolean).join("，");
    const exchanges = rows.filter(row => row.recipient && row.origin);
    return <section className="canvas-dispatch-goal">
        <h3>{project.goal}</h3>
        <GoalControls project={project} readOnly={readOnly}/>
        {onAdjust ? <Button type="text" size="small" onClick={onAdjust}>调整此工程</Button> : null}
        {rows.length > 0 && <div className="dispatch-task-progress">
            <span>已完成 {completed} / {rows.length}</span>
            <progress aria-label="已完成任务" value={completed} max={rows.length} />
        </div>}
        {summary && !project.paused && project.status === "running" ? <p className="canvas-dispatch-project-progress">{summary}</p> : null}
        {exchanges.length > 0 && <details className="canvas-dispatch-mutations canvas-dispatch-exchanges">
            <summary>协作问答 · {exchanges.length} 条</summary>
            <ol>{exchanges.map(({ task, recipient, origin, status }) => <li key={task.id}>
                <button type="button" onClick={() => onTask(task.id)}>
                    <ProjectAgentAvatar task={task} owner={recipient} />{origin}<ChevronRight size={14} aria-hidden />
                </button>
                <p>{task.instruction}</p>
                <p>{task.status === "completed" && task.output?.text ? task.output.text : status}</p>
            </li>)}</ol>
        </details>}
        <ul>{rows.map(({ task, status, relation, origin, recipient }) => <li key={task.id}>
            <button type="button" className="canvas-dispatch-task canvas-dispatch-project-task" onClick={() => onTask(task.id)}>
                <strong><ProjectAgentAvatar task={task} owner={recipient} />{task.title}</strong><small className="canvas-dispatch-project-status">{project.paused && (task.status === "queued" || task.offlineRetryAt) ? "已暂停" : status}</small><ChevronRight size={14} aria-hidden />
                <small className="canvas-dispatch-dependencies">{({ analysis: "分析", text: "文案", markdown: "文档", script: "分镜", image: "绘图", video: "视频", audio: "音频" })[task.kind]} Agent · {task.instruction}</small>
                {origin ? <small className="canvas-dispatch-prerequisite-origin">{origin}</small> : null}
                {relation ? <small className="canvas-dispatch-dependencies">{relation}</small> : null}
            </button>
        </li>)}</ul>
        {project.mutationCount > 0 ? <details className="canvas-dispatch-mutations">
            <summary>动态改图记录 · {project.mutationCount} 次 · 当前第 {project.planVersion} 版</summary>
            <ol>{project.mutations.map(mutation => {
                const additions = mutation.addedTasks?.map(task => task.title || task.id) ?? mutation.addedTaskIds;
                return <li key={mutation.id}>
                    <p>第 {mutation.planVersion} 版 · {mutationActor(mutation.actor, mutation.actorTitle)}</p>
                    <time dateTime={mutation.createdAt}>{new Date(mutation.createdAt).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" })}</time>
                    <p>{mutation.reason}</p>
                    {additions?.length ? <p>新增任务 · {additions.join("、")}</p> : null}
                </li>;
            })}</ol>
        </details> : null}
    </section>;
}

export function CanvasDispatchGoalTask({ project, task, readOnly, onLocateNodes }: {
    project: AssistantGoalProject; task: AssistantGoalTask; readOnly: boolean; onLocateNodes: (ids: string[]) => void;
}) {
    const client = useQueryClient();
    const listKey = assistantGoalProjectsKey(project.canvasId);
    const detailKey = assistantGoalProjectKey(project.id);
    const mutationKey = ["assistant-goal-task-action", project.id, task.id];
    const [pendingAction] = useMutationState({
        filters: { mutationKey, exact: true, status: "pending" },
        select: item => item.state.variables as TaskAction,
    });
    const mutation = useMutation({
        mutationKey,
        scope: { id: project.id },
        mutationFn: (action: TaskAction) => updateAssistantGoalTask(project.id, task.id, action),
        onSuccess: async updated => {
            await Promise.all([client.cancelQueries({ queryKey: detailKey }), client.cancelQueries({ queryKey: listKey })]);
            const latest = (current?: AssistantGoalProject) => current && current.planVersion > updated.planVersion ? current : updated;
            client.setQueryData<AssistantGoalProject>(detailKey, latest);
            client.setQueryData<AssistantGoalProject[]>(listKey, projects => projects?.some(goal => goal.id === updated.id)
                ? projects.map(goal => goal.id === updated.id ? latest(goal) : goal) : projects);
        },
        onSettled: () => {
            void client.invalidateQueries({ queryKey: detailKey });
            void client.invalidateQueries({ queryKey: listKey });
        },
    });
    const { status, relation, origin, recipient } = taskProgress(task, project.tasks);
    const output = task.output;
    const nodeId = output?.nodeId || (task.mediaProposalId && task.targetNodeId);
    const actions = (["cancel", "retry"] as const).filter(action => (action === "cancel" ? task.canCancel : task.canRetry) || pendingAction === action);
    const act = (action: TaskAction) => {
        if (readOnly || client.isMutating({ mutationKey, exact: true }) || !(action === "cancel" ? task.canCancel : task.canRetry)) return;
        mutation.mutate(action);
    };

    return <section className="canvas-dispatch-goal canvas-dispatch-project-detail" role="log" aria-label={`${task.title}的会话记录`}>
        <p><ProjectAgentAvatar task={task} owner={recipient} />{task.instruction}</p>
        <p role="status">{status}{task.kind === "image" ? ` · 第 ${task.revision ?? 1} 版` : ""}</p>
        {origin ? <p className="canvas-dispatch-prerequisite-origin">{origin}</p> : null}
        {relation ? <p className="canvas-dispatch-project-progress">{relation}</p> : null}
        {task.status === "queued" && task.mediaStatus === "pending" ? <CanvasDispatchMediaOrder project={project} task={task} readOnly={readOnly} /> : null}
        {output?.rows?.length ? <ol className="canvas-dispatch-script" aria-label="分镜稿">
            {output.rows.map((row, index) => <li key={index}>
                <strong>第 {index + 1} 镜 · {row.durationSeconds} 秒</strong>
                <p>{row.plotDescription}</p>
                {STORYBOARD_COLUMNS.map(({ label, value }) => {
                    if (value === "shotNumber" || value === "durationSeconds" || value === "plotDescription" || value === "assets") return null;
                    return row[value] ? <p key={value}><span>{label}　</span>{row[value]}</p> : null;
                })}
                {row.mustHave?.length ? <p>必备项　{row.mustHave.join("、")}</p> : null}
                {row.optionalDetails?.length ? <p>可选细节　{row.optionalDetails.join("、")}</p> : null}
            </li>)}
        </ol> : output?.text ? <CanvasAssistantReply text={output.text} /> : null}
        {output?.review?.feedback ? <details>
            <summary>独立审稿记录{output.review.draftNumber ? ` · 第 ${output.review.draftNumber} 稿` : ""}</summary>
            <CanvasAssistantReply text={output.review.feedback} />
        </details> : null}
        {nodeId ? <button type="button" className="canvas-dispatch-locate" onClick={() => onLocateNodes([nodeId])}>
            <Crosshair size={14} aria-hidden />{output?.nodeId ? "在画布上查看交付" : "在画布上查看原卡"}
        </button> : null}
        {!readOnly && <TaskSteering project={project} task={task} busy={Boolean(pendingAction)} />}
        {task.failure ? <p role="status">{task.failure}</p> : null}
        {task.hasRevisionDraft && task.canRetry ? <p className="canvas-dispatch-project-progress">已保留原稿和反馈。返修后会重新审稿，已完成的其他任务保持不变。</p> : null}
        {!readOnly && actions.length ? <div className="canvas-dispatch-project-actions">
            {actions.map(action => <Button key={action} size="small" danger={action === "cancel"} disabled={Boolean(pendingAction)}
                aria-busy={pendingAction === action || undefined} onClick={() => act(action)}>
                {pendingAction === action ? pendingLabels[action] : action === "retry" && task.hasRevisionDraft ? "继续返修" : actionLabels[action]}
            </Button>)}
        </div> : null}
        {mutation.error ? <p role="alert">{mutation.variables === "cancel" ? "停止任务失败" : "重试任务失败"}。{mutation.error.message}</p> : null}
    </section>;
}
