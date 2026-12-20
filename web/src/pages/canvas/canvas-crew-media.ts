import { nativeCreationStage } from "@/lib/canvas/canvas-node-task-state";
import type { AssistantProductionTargetStatus } from "@/services/api/agent-assistant";
import { awaitingDraftSubmission, nativeDraftRun, type NativeTurnDrafts, type NativeTurnStage } from "../chat/chat-native-drafts";
import type { CanvasAssistantGenerationRow, canvasGenerationStage } from "./canvas-assistant-node-generation-state";
import { activeCrewJob, type CrewJob, type CrewRole, type CrewState } from "./canvas-crew-jobs";

const roles = { image: "visual", audio: "sound", video: "director" } as const;
const names = { image: "图片", audio: "音频", video: "视频" } as const;

export function nativeCrewJobs(drafts: NativeTurnDrafts, editable: boolean): CrewJob[] {
    return drafts.flatMap<CrewJob>(draft => {
        const run = nativeDraftRun(draft);
        const base = { role: roles[draft.kind], nodeId: draft.node.id };
        if (editable && draft.automatic?.queueReason) return [{ ...base, state: "queued", label: draft.automatic.queueReason }];
        if (editable && draft.automatic) return [{ ...base, state: "working", label: "核对" + draft.label + "模型和参数" }];
        if (!run) return editable && awaitingDraftSubmission(draft)
            ? [{ ...base, state: "confirm", label: "等待确认生成" + draft.label }] : [];
        if (run.needsConfirmation) return [{ ...base, state: "issue", label: "需核对任务状态" }];
        if (run.localQueue && run.state === "running") return [{ ...base, state: "queued", label: nativeCreationStage(run) }];
        switch (run.state) {
            case "awaiting_confirmation": return [{ ...base, state: "confirm", label: "等待确认费用" }];
            case "failed":
            case "interrupted": return [{ ...base, state: "issue", label: run.canRetrieve ? "结果待取回" : nativeCreationStage(run) }];
            case "submitting": return [{ ...base, state: "working", label: "正在提交" + draft.label }];
            case "running":
            case "pending": return [{ ...base, state: "waiting", label: draft.label + "生成中，等待渠道返回" }];
            case "completed": return [{ ...base, state: "done", label: draft.label + "已回填" }];
        }
    });
}

type Stage = Exclude<ReturnType<typeof canvasGenerationStage>, "hidden">;
export type OrderCard = CanvasAssistantGenerationRow & { stage: Stage; target?: AssistantProductionTargetStatus; unavailable?: boolean };

const orderStates: Record<Stage, CrewState> = {
    submitting: "working", pending: "confirm", checking: "waiting", generating: "waiting",
    completed: "done", failed: "issue", stopped: "stopped", retrieve: "issue",
};
export const orderLabels = {
    submitting: "正在提交", pending: "待确认生成", checking: "正在核对状态", generating: "生成中",
    completed: "已完成", failed: "生成失败", stopped: "已停止", retrieve: "结果待取回",
};

export function orderCrewJob(card: OrderCard): CrewJob {
    const { node, stage, proposal, target } = card;
    const role: CrewRole = roles[proposal.kind];
    const base = { role, nodeId: node.id };
    if (card.unavailable) return { ...base, state: "issue", label: "暂时无法读取任务状态" };
    let label: string = orderLabels[stage];
    if (stage === "generating") {
        const phase = target?.outcome?.phase;
        label = phase === "ready" ? "等待回填画布" : phase === "fetching" ? "正在取回结果" :
            node.metadata?.taskStatus === "queued" ? "排队中" : "生成中，等待渠道返回";
    }
    return { ...base, state: orderStates[stage], label: names[proposal.kind] + " · " + label };
}

// A model turn can finish while its independent work continues. Only tasks
// tied to that turn may replace the model's settled caption.
export function crewProgress(jobs: readonly CrewJob[], native?: NativeTurnStage): NativeTurnStage | undefined {
    const active = jobs.filter(activeCrewJob);
    if (active.length) {
        const label = active.length > 1 ? `${active.length} 项任务进行中` :
            native?.state === "working" ? native.label : active[0].state === "waiting" ? "等待任务返回" : "正在执行任务";
        return { state: "working", label, startedAt: native?.state === "working" ? native.startedAt : undefined };
    }
    const issue = jobs.find(job => job.state === "issue");
    if (issue) return { state: "attention", label: "任务需要处理" };
    const confirm = jobs.find(job => job.state === "confirm");
    if (confirm) return { state: "waiting", label: "等待确认" };
    if (jobs.some(job => job.state === "queued")) return { state: "waiting", label: "等待任务开始" };
    const stopped = jobs.find(job => job.state === "stopped");
    if (stopped) return { state: "attention", label: stopped.label };
    if (native) return native;
    if (jobs.length) return { state: "done", label: "任务已完成" };
}
