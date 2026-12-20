import type { AgentLifecycleEvent, AssistantHistory, AssistantPlan, AssistantReasoningSegment, AssistantTurn } from "@/services/api/agent-assistant";
import { assistantLifecycleText } from "./canvas-assistant-copy";

export type AssistantActivity = {
    startedAt: number;
    lastProgressAt?: number;
    steps: Array<{ label: string; elapsedMs: number }>;
};

export function readableAssistantReasoning(segments: AssistantReasoningSegment[]) {
    return segments.filter(segment => segment && (segment.status === "done" || segment.status === "streaming") &&
        typeof segment.text === "string" && segment.text.trim());
}

export function activityDuration(ms: number) {
    const seconds = Math.floor(Math.max(0, ms) / 1000);
    if (seconds < 60) return `${seconds} 秒`;
    return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

export function recordedModelSteps(metrics: AssistantTurn["metrics"]) {
    if (!Array.isArray(metrics?.modelStages)) return [];
    return metrics.modelStages.flatMap(item => {
        const label = assistantLifecycleText({ phase: "model", stage: item?.stage });
        return label && Number.isFinite(item.elapsedMs) ? [{ label, elapsedMs: item.elapsedMs }] : [];
    });
}

/** Store only event-derived display labels. Never retain partial reply text, tool args or replaced summaries. */
export function noteActivity(run: { activity?: AssistantActivity }, label?: string | null) {
    const activity = run.activity;
    if (!label || !activity || activity.steps.at(-1)?.label === label) return;
    const step = { label, elapsedMs: Math.max(0, Date.now() - activity.startedAt) };
    run.activity = { ...activity, lastProgressAt: Date.now(), steps: [...activity.steps.slice(-39), step] };
}

export function lifecycleActivity(event?: AgentLifecycleEvent | null) {
    if (!event) return;
    if (event.phase === "business" && event.stage === "delegating") {
        const tasks = event.goalTeam?.tasks;
        if (event.goalTeam?.status === "completed") return "正在检查交付内容";
        if (event.goalTeam?.status !== "running" || !tasks?.length) return "正在核对任务进度";
        const done = tasks.filter(task => task.status === "completed").length;
        const label = tasks.some(task => task.status === "reviewing") ? "正在检查任务结果"
            : tasks.some(task => task.status === "revising") ? "正在修改内容" : "正在处理任务";
        return `${label} · 已完成 ${done}/${tasks.length}`;
    }
    if (event.phase === "retry_end" || event.phase === "compaction_end") return "正在等待模型响应";
    return assistantLifecycleText(event)?.replace(/。$/, "") ||
        (event.phase === "tool" ? "正在执行操作" : event.phase === "tool_end" ? "正在继续处理" : undefined);
}

export function planActivity(plan?: AssistantPlan | null) {
    if (!plan?.items.length) return;
    const done = plan.items.filter(item => item.status === "done").length;
    return `计划已更新 · 已完成 ${done}/${plan.items.length}`;
}

export function reasoningActivity(segments: AssistantReasoningSegment[]) {
    const readable = readableAssistantReasoning(segments);
    if (!readable.length) return;
    const stage = readable.at(-1)?.status === "streaming" ? "正在思考" : "已收到思考摘要";
    return readable.length > 1 ? `${stage} · 第 ${readable.length} 段` : stage;
}

export function recoverActivity(run: { activity?: AssistantActivity }, active: NonNullable<AssistantHistory["active"]>, sameTurn: boolean) {
    if (active.agentMode !== "super") {
        run.activity = undefined;
        return;
    }
    const start = Date.parse(active.createdAt);
    if (!sameTurn || !run.activity) {
        run.activity = { startedAt: Number.isFinite(start) ? Math.min(Date.now(), start) : Date.now(), steps: [] };
    }
    noteActivity(run, lifecycleActivity(active.lifecycle) || (active.streamed?.trim() ? "正在组织回复" : undefined) ||
        reasoningActivity(active.reasoning || []) || planActivity(active.plan) || "正在等待模型响应");
}
