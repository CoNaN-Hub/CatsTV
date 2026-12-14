import { useMutation } from "@tanstack/react-query";
import { Button } from "antd";
import { MessageSquarePlus } from "lucide-react";
import { nanoid } from "nanoid";
import { useState } from "react";
import type { AssistantGoalProject, AssistantGoalTask } from "@/services/api/agent-assistant";
import { useCanvasAgentSteering } from "./use-canvas-agent-motion";

type Draft = { revision: number; text: string; requestId: string };

export function TaskSteering({ project, task, busy }: {
    project: AssistantGoalProject; task: AssistantGoalTask; busy: boolean;
}) {
    const steer = useCanvasAgentSteering(project.canvasId);
    const [draft, setDraft] = useState<Draft>();
    const send = useMutation({
        scope: { id: project.id },
        mutationFn: (item: Draft) => steer({ projectId: project.id, taskId: task.id, revision: item.revision },
            item.text.trim(), item.requestId),
        onSuccess: () => setDraft(undefined),
    });
    const available = project.status === "running" && !project.paused && task.status === "running" &&
        !task.replyAs && !task.mediaStatus && ["text", "markdown", "script", "analysis"].includes(task.kind) && !!task.revision;
    if (!draft) return <>
        {send.isSuccess && <p role="status">补充要求已送达，任务已重新排队。</p>}
        {available && <Button type="text" size="small" icon={<MessageSquarePlus size={14} />} disabled={busy}
            onClick={() => {
                send.reset();
                setDraft({ revision: task.revision!, text: "", requestId: nanoid() });
            }}>补充要求</Button>}
    </>;
    const changed = !available || task.revision !== draft.revision;
    const blocked = busy || send.isPending || changed || !draft.text.trim();
    return <form className="dispatch-task-steer" onSubmit={event => {
        event.preventDefault();
        event.stopPropagation();
        if (!blocked) send.mutate(draft);
    }}>
        <label>给「{task.title}」补充要求
            <input autoFocus maxLength={300} value={draft.text} placeholder="例如，保留结尾，把开场缩到 10 秒"
                readOnly={send.isPending || changed}
                onChange={event => {
                    send.reset();
                    setDraft({ ...draft, text: event.target.value, requestId: nanoid() });
                }} />
        </label>
        {send.isPending ? <p role="status">正在发送…</p> : changed ? <p role="alert">任务已变化。请复制保留这段要求，查看最新进度。</p>
            : send.error ? <p role="alert">{send.error.message}</p> : <small>此任务会按新要求重新执行，其他独立任务继续。</small>}
        <div className="canvas-dispatch-project-actions">
            <Button size="small" disabled={send.isPending} onClick={() => setDraft(undefined)}>取消</Button>
            <Button size="small" type="primary" htmlType="submit" disabled={blocked}>发送</Button>
        </div>
    </form>;
}
