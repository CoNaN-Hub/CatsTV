import type { AgentLifecycleEvent, AgentProgress, AgentProgressStep, AssistantHistory, AssistantPlan, AssistantReasoningSegment, AssistantTurn } from "@/services/api/agent-assistant";
import { assistantLifecycleText } from "./canvas-assistant-copy";

export type ActivityState = "thinking" | "working" | "waiting" | "attention" | "done";
type ActivityStep = { label: string; elapsedMs: number; state?: ActivityState; completed?: boolean; kind?: "plan" | "write" | "model"; tool?: string; phase?: AgentLifecycleEvent["phase"]; stage?: AgentLifecycleEvent["stage"] };
export type AssistantActivity = {
    startedAt: number;
    lastProgressAt?: number;
    serverAt?: number;
    steps: ActivityStep[];
    note?: string;
    updates?: string[];
    reviewPhase?: AgentProgress["reviewPhase"];
    draftPrompt?: AgentProgress["draftPrompt"];
    plan?: AssistantPlan | null;
    canvas?: AgentProgress["canvas"];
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

function eventState(event: AgentLifecycleEvent): ActivityState {
    if (event.stage === "observation_unavailable" || (event.phase === "tool_end" && event.success === false)) return "attention";
    if (event.phase === "retry" || event.phase === "retry_end" || event.stage === "retrying") return "waiting";
    if (event.phase === "model" && event.stage !== "output") return "thinking";
    return "working";
}

function eventStep(event: AgentLifecycleEvent, elapsedMs: number): ActivityStep | undefined {
    const label = lifecycleActivity(event);
    if (!label) return;
    const completed = event.phase === "tool_end" && event.success === true;
    const tool = event.toolName?.replaceAll(".", "_");
    const kind = event.phase === "model" && event.stage !== "retrying" ? "model" :
        tool === "plan_update" ? "plan" :
        completed && tool?.startsWith("canvas_") && /_(create|configure|update|append|bind_asset|delete|move|align|submit|deliver|render|remove)$/.test(tool) ? "write" : undefined;
    return { label: completed ? label.replace(/，正在继续制作$/, "") : label, elapsedMs,
        state: eventState(event), completed, kind, tool, phase: event.phase, stage: event.stage };
}

function displaySteps(steps: AgentProgressStep[], live?: AgentLifecycleEvent | null) {
    return steps.slice(-40).flatMap(item => {
        if (!Number.isFinite(item?.elapsedMs) || item.elapsedMs < 0) return [];
        const goalTeam = item === steps.at(-1) && item.stage === "delegating" ? live?.goalTeam : undefined;
        return eventStep({ ...item, type: "lifecycle", goalTeam }, item.elapsedMs) ?? [];
    });
}

export function recordedModelSteps(metrics: AssistantTurn["metrics"]): ActivityStep[] {
    if (metrics?.activitySteps?.length) return displaySteps(metrics.activitySteps);
    return displaySteps((metrics?.modelStages ?? []).map(item => ({ ...item, phase: "model" })));
}

type ActivityOwner = { activity?: AssistantActivity };

export function settledActivity(activity: AssistantActivity): AssistantActivity {
    return { startedAt: activity.startedAt, steps: activity.steps, ...(activity.updates?.length ? { updates: activity.updates } : {}) };
}

/** Do not treat a read of the same history as a new signal from the model. */
export function applyProgress(run: ActivityOwner, progress: AgentProgress, live?: AgentLifecycleEvent | null) {
    const activity = run.activity;
    if (!activity || !Number.isSafeInteger(progress.updatedAt) || !Array.isArray(progress.steps) ||
        (activity.serverAt !== undefined && progress.updatedAt < activity.serverAt)) return;
    const steps = displaySteps(progress.steps, live);
    const at = Math.min(Date.now(), progress.updatedAt);
    const receipt = progress.canvas;
    const canvas = receipt?.canvasId && Number.isSafeInteger(receipt.revision) && Array.isArray(receipt.nodeIds) &&
        receipt.revision > (activity.canvas?.revision ?? -1) ? receipt : activity.canvas;
    const draft = progress.draftPrompt;
    const draftPrompt = draft && ["image", "video", "audio"].includes(draft.kind) && Number.isInteger(draft.index) &&
        draft.index >= 0 && draft.index < 24 && typeof draft.text === "string" && draft.text.length <= 8000 ? draft : undefined;
    const updates = Array.isArray(progress.updates) ? progress.updates.slice(-12).filter(text => typeof text === "string" && text.length <= 200) : undefined;
    run.activity = { ...activity, canvas, updates, draftPrompt, reviewPhase: progress.reviewPhase, steps: steps.length ? steps : activity.steps,
        serverAt: progress.updatedAt, lastProgressAt: Math.max(activity.lastProgressAt ?? 0, at),
        note: typeof progress.note === "string" && progress.note.length <= 200 ? progress.note : undefined };
}

export function noteActivity(run: ActivityOwner, label?: string | null, state: ActivityState = "thinking") {
    const activity = run.activity;
    if (!label || !activity || activity.steps.at(-1)?.label === label) return;
    const now = Date.now();
    const step = { label, elapsedMs: Math.max(0, now - activity.startedAt), state };
    run.activity = { ...activity, lastProgressAt: now, steps: [...activity.steps.slice(-39), step], note: undefined };
}

export function noteLifecycle(run: ActivityOwner, event: AgentLifecycleEvent) {
    const activity = run.activity;
    if (!activity) return;
    const now = Date.now();
    const step = eventStep(event, Math.max(0, now - activity.startedAt));
    if (!step || activity.steps.at(-1)?.label === step.label) return;
    run.activity = { ...activity, lastProgressAt: now, steps: [...activity.steps.slice(-39), step], note: undefined };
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

export function applyActivityPlan(activity: AssistantActivity, plan: AssistantPlan | null) {
    const at = Date.parse(plan?.updatedAt ?? "");
    if (at < activity.startedAt || at < Date.parse(activity.plan?.updatedAt ?? "")) return activity;
    return { ...activity, plan };
}

export function reasoningActivity(segments: AssistantReasoningSegment[]) {
    const readable = readableAssistantReasoning(segments);
    if (!readable.length) return;
    const stage = readable.at(-1)?.status === "streaming" ? "正在思考" : "已收到思考摘要";
    return readable.length > 1 ? `${stage} · 第 ${readable.length} 段` : stage;
}

export function recoverActivity(run: { activity?: AssistantActivity; streamed: string }, active: NonNullable<AssistantHistory["active"]>, sameTurn: boolean) {
    if (active.agentMode !== "super") {
        run.activity = undefined;
        return;
    }
    const start = Date.parse(active.createdAt);
    if (!sameTurn || !run.activity) {
        run.activity = { startedAt: Number.isFinite(start) ? Math.min(Date.now(), start) : Date.now(), steps: [] };
    } else if (active.streamed?.trim() && active.streamed.trim() !== run.streamed.trim()) {
        // An unchanged lifecycle label can cover many real answer updates.
        run.activity = { ...run.activity, lastProgressAt: Date.now() };
    }
    if (active.plan !== undefined) run.activity = applyActivityPlan(run.activity, active.plan);
    if (active.progress) {
        applyProgress(run, active.progress, active.lifecycle);
        if (run.activity.steps.length) return;
    }
    if (active.lifecycle) noteLifecycle(run, active.lifecycle);
    else noteActivity(run, (active.streamed?.trim() ? "正在组织回复" : undefined) ||
        reasoningActivity(active.reasoning || []) || planActivity(active.plan) || "正在等待模型响应");
    if (!sameTurn && !active.progress && Number.isFinite(start)) run.activity.lastProgressAt = Math.min(Date.now(), start);
}
