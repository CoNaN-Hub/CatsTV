import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Crosshair, Pause, Pencil, Play, Square, Trash2 } from "lucide-react";
import { useState } from "react";
import { assistantGoalProjectKey, assistantGoalProjectsKey, controlAssistantGoalProject, type AssistantGoalProject } from "@/services/api/agent-assistant";
import type { CanvasNodeData } from "@/types/canvas";

export function GoalControls({ project, readOnly }: { project: AssistantGoalProject; readOnly: boolean }) {
    const client = useQueryClient();
    const [confirm, setConfirm] = useState(false);
    const list = assistantGoalProjectsKey(project.canvasId);
    const detail = assistantGoalProjectKey(project.id);
    const change = useMutation({
        scope: { id: project.id },
        mutationFn: (action: "pause" | "resume" | "cancel") => controlAssistantGoalProject(project.id, action),
        onSuccess: async next => {
            setConfirm(false);
            await Promise.all([list, detail].map(queryKey => client.cancelQueries({ queryKey })));
            client.setQueryData(detail, next);
            client.setQueryData<AssistantGoalProject[]>(list, current => current?.map(item => item.id === next.id ? next : item));
        },
        onSettled: () => { for (const queryKey of [list, detail]) void client.invalidateQueries({ queryKey }); },
    });
    const done = project.tasks.filter(t => t.status === "completed").length;
    const running = project.status === "running";
    const state = running ? project.paused ? "已暂停调度" : "执行中" :
        project.tasks.some(t => t.failure === "任务已取消") ? "已取消" :
        project.status === "failed" ? "未完成" : project.summaryStatus === "failed" ? "汇总失败" :
        project.summaryStatus === "completed" ? "已完成" : "正在汇总";
    return <>
        <div className="dispatch-tools">
            <small>计划 V{project.planVersion} · {state} · {done}/{project.tasks.length}</small>
            {!readOnly && running && !confirm && <>
                <button disabled={change.isPending} onClick={() => change.mutate(project.paused ? "resume" : "pause")}>
                    {project.paused ? <><Play size={13}/>恢复</> : <><Pause size={13}/>暂停</>}
                </button>
                <button disabled={change.isPending} onClick={() => setConfirm(true)}><Square size={12}/>取消</button>
            </>}
        </div>
        <progress aria-label="已完成任务" value={done} max={project.tasks.length || 1}/>
        {running && project.paused && <small>暂停领取新任务，已开始的步骤会继续完成。</small>}
        {running && !readOnly && confirm && <div className="dispatch-tools">
            <span>取消剩余任务？已交付的卡片会保留。</span>
            <button disabled={change.isPending} onClick={() => setConfirm(false)}>返回</button>
            <button disabled={change.isPending} onClick={() => change.mutate("cancel")}>确认取消</button>
        </div>}
        {change.error && <p role="alert">{change.error.message}</p>}
    </>;
}

export type MemoryActions = {
    onSaveNote?: (node: CanvasNodeData, content: string) => void;
    onDeleteNote?: (node: CanvasNodeData) => void;
};
export function projectNotes(nodes: CanvasNodeData[]) {
    return nodes.filter(node => ["text", "markdown"].includes(node.type) &&
        /^项目记忆(?:\s*[:：]\s*\S[^\r\n]{0,47})?$/u.test(node.title?.trim() || ""));
}

export function ProjectNotes({ notes, onSaveNote, onDeleteNote, onLocateNodes }: MemoryActions & {
    notes: CanvasNodeData[]; onLocateNodes: (ids: string[]) => void;
}) {
    const [edit, setEdit] = useState<{ node: CanvasNodeData; draft: string; deleting: boolean }>();
    return <>
        <small>来自当前画布的记忆卡。编辑或删除会同步修改原卡。</small>
        {!notes.length && <p>还没有项目记忆。试着对 Super Agent 说「记住雾桥档案的主角是林岚」。</p>}
        {notes.map(node => {
            const content = node.metadata?.content || "";
            const active = edit?.node.id === node.id ? edit : undefined;
            const changed = active && (active.node.metadata?.content !== node.metadata?.content || active.node.title !== node.title);
            const locked = node.metadata?.locked;
            return <section key={node.id} className="canvas-dispatch-goal">
                <h3>{node.title}</h3>
                {active && !active.deleting ? <textarea aria-label="编辑记忆" rows={6} value={active.draft}
                    onChange={e => setEdit({ ...active, draft: e.target.value })}/> :
                    <div className="dispatch-note">{content || "空白记忆卡"}</div>}
                {changed && <p role="alert">原卡已更新，请取消后重新查看。</p>}
                {active?.deleting && <p>同时删除画布上的这张记忆卡？</p>}
                <div className="dispatch-tools">
                    {active ? <>
                        <button onClick={() => setEdit(undefined)}>取消</button>
                        <button disabled={locked || changed || (!active.deleting && !active.draft.trim())}
                            onClick={() => {
                                if (active.deleting) onDeleteNote?.(node);
                                else onSaveNote?.(node, active.draft);
                                setEdit(undefined);
                            }}>{active.deleting ? "确认删除" : "保存修改"}</button>
                    </> : <>
                        <button onClick={() => onLocateNodes([node.id])}><Crosshair size={14}/>定位</button>
                        {locked ? <small>已锁定</small> : <>
                            {onSaveNote && <button disabled={!!edit} onClick={() => setEdit({ node, draft: content, deleting: false })}><Pencil size={13}/>编辑</button>}
                            {onDeleteNote && <button disabled={!!edit} onClick={() => setEdit({ node, draft: content, deleting: true })}><Trash2 size={13}/>删除</button>}
                        </>}
                    </>}
                </div>
            </section>;
        })}
        {edit && !notes.some(n => n.id === edit.node.id) && <button onClick={() => setEdit(undefined)}>原卡已移除，结束编辑</button>}
    </>;
}
