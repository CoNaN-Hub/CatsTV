import { authoritativeNodeOutcome } from "@/lib/canvas/canvas-node-failure-state";
import { isTaskOutcomeWorking, readNodeTaskOutcome } from "@/lib/task-outcome";
import type { CanvasNativeCreationRun, CanvasNodeData } from "@/types/canvas";

export function isNativeCanvasCreationActive(run?: Pick<CanvasNativeCreationRun, "state">) {
    return run?.state === "submitting" || run?.state === "running" || run?.state === "pending";
}

// 渠道在两次查询之间会从 running 回到 pending，用户看到的仍是同一轮生成。
const nativeStages = {
    submitting: "正在提交", running: "生成中", pending: "生成中", awaiting_confirmation: "等待确认费用",
    failed: "生成失败", interrupted: "结果未回填", completed: "已完成",
};

export function nativeCreationStage(run: Pick<CanvasNativeCreationRun, "state" | "needsConfirmation" | "canRetrieve" | "localQueue">) {
    if (run.needsConfirmation) return "状态待确认";
    if (run.localQueue && run.state === "running") return "本机排队中";
    if (run.canRetrieve && (run.state === "pending" || run.state === "running")) return "生成中 · 等待渠道结果";
    return nativeStages[run.state];
}

/** 本机任务单独保存回执，生成期间保留原素材的 status 和历史 taskId。 */
export function canvasNodeTaskFeedback(node: CanvasNodeData): CanvasNativeCreationRun | "task" | undefined {
    const meta = node.metadata;
    const run = meta?.nativeCreation;
    if (run && (isNativeCanvasCreationActive(run) || run.needsConfirmation || run.state === "awaiting_confirmation")) return run;
    if (meta?.status === "loading") return "task";
    // Agent 的任务回执可能先于卡片状态抵达。历史 taskId 本身不能触发动画。
    if (meta?.taskId && (meta.taskStatus === "queued" || meta.taskStatus === "running") && isCanvasNodeGenerating(node)) return "task";
    if (run && (run.state === "failed" || run.state === "interrupted") &&
        (run.canRetrieve || meta?.creationModelSelection === undefined || meta.creationModelSelection?.provider === run.provider)) return run;
}

/** A historical taskId is not a lock. Only live task states / submission are. */
export function isCanvasNodeGenerating(node: CanvasNodeData | undefined, runningNodeId?: string | null) {
    if (!node) return false;
    if (runningNodeId === node.id) return true;
    const meta = node.metadata;
    if (isNativeCanvasCreationActive(meta?.nativeCreation)) return true;
    if (meta?.status === "error") return false;
    // A locally derived outcome only repeats old display rules; it is not a live task.
    const outcome = authoritativeNodeOutcome(meta);
    if (outcome) {
        if (outcome.phase === "running" || outcome.phase === "fetching") return true;
        if (outcome.phase === "ready") return !meta?.content && !meta?.storageKey && meta?.status !== "success";
        return false;
    }
    if (meta?.taskId && (meta.taskStatus === "queued" || meta.taskStatus === "running")) return true;
    if (meta?.taskStatus === "succeeded" && !meta.content && !meta.storageKey) return true;
    if (["succeeded", "failed", "cancelled"].includes(meta?.taskStatus || "")) return false;
    return meta?.status === "loading" || Boolean(meta?.taskId && meta.status !== "success");
}

export function hasCancellableCanvasNodeTask(node: CanvasNodeData | undefined) {
    if (isNativeCanvasCreationActive(node?.metadata?.nativeCreation)) return false;
    if (!node) return false;
    if (isCanvasNodeGenerating(node)) return true;
    const meta = node.metadata;
    if (isTaskOutcomeWorking(authoritativeNodeOutcome(meta))) return true;
    return Boolean(meta?.taskId && isTaskOutcomeWorking(readNodeTaskOutcome(meta)));
}
