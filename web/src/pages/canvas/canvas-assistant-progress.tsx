import { Check, ChevronDown, CircleAlert, CircleCheck, CirclePause, Clock3 } from "lucide-react";
import { memo, useContext, useEffect, useState, type CSSProperties } from "react";
import { CrewRows } from "./canvas-crew-cat";
import { CanvasCrewContext } from "./canvas-crew-context";
import { nativeOutputSummary } from "@/lib/canvas/native-model-settings";
import { externalProviderLabel } from "@/lib/creation-channels";
import { crewRows, settledCrewJob } from "./canvas-crew-jobs";
import { crewProgress } from "./canvas-crew-media";
import type { AssistantReasoningSegment, AssistantTurn } from "@/services/api/agent-assistant";
import { activityDuration, readableAssistantReasoning, recordedModelSteps, type ActivityState, type AssistantActivity } from "./canvas-assistant-activity";
import { AssistantWaitNotice, quietFor, QUIET_MS } from "./assistant-wait-notice";
import { nativeDraftRun, type NativeTurnStage } from "../chat/chat-native-drafts";

const dots = Array.from({ length: 25 }, (_, i) => {
    const x = i % 5 - 2, y = Math.floor(i / 5) - 2;
    const distance = Math.hypot(x, y);
    return {
        "--ripple": `${distance * 0.23 - 1.8}s`,
        "--sweep": `${(x + y * 0.36) * 0.115 - 1.12}s`,
        "--orbit": `${Math.atan2(y, x) / (2 * Math.PI) * 2.6 - 2.6}s`,
        "--density": distance > 2.5 ? 0.32 : 1,
    } as CSSProperties;
});

const DotMatrix = memo(function DotMatrix() {
    return <span className="assistant-dot-matrix" aria-hidden="true">{dots.map((style, i) => <i key={i} style={style} />)}</span>;
});

type Props = {
    latest?: boolean;
    mediaStage?: NativeTurnStage;
    activity?: AssistantActivity;
    turn?: AssistantTurn;
    reconnecting?: boolean;
    segments: AssistantReasoningSegment[];
    open: boolean;
    onOpenChange: (open: boolean) => void;
};

function liveView(activity: AssistantActivity | undefined, now: number, reconnecting?: boolean) {
    const last = activity?.steps.at(-1);
    // A tool receipt may precede the model's next plan update by a whole turn.
    // Don't advertise work as upcoming once the canvas has already changed.
    const change = activity?.steps.findLast(step => step.completed && (step.kind === "write" || step.kind === "plan"));
    const behind = activity && change?.kind === "write" &&
        !(Date.parse(activity.plan?.updatedAt ?? "") > activity.startedAt + change.elapsedMs);
    const items = behind ? [] : activity?.plan?.items ?? [];
    const done = items.filter(item => item.status === "done");
    const doing = items.find(item => item.status === "doing");
    const needs = !doing && items.find(item => item.status === "needs_user" || item.status === "blocked");
    let state: ActivityState = last?.state ?? "waiting";
    let label = last?.label ?? "正在等待模型响应";
    if (reconnecting) {
        state = "waiting";
        label = "正在重新读取任务状态";
    } else if (needs) {
        state = "attention";
        label = needs.status === "needs_user" ? "等待你确认" : "制作步骤受阻";
    } else if (activity && quietFor(activity, now) >= QUIET_MS && state !== "attention") {
        state = "waiting";
        label = "等待新的进展";
    } else if (activity?.draftPrompt) {
        state = "working";
        label = "正在编写提示词" + (activity.draftPrompt.index ? " · 第 " + (activity.draftPrompt.index + 1) + " 条" : "");
    } else if (activity?.reviewPhase && last?.kind === "model" && !items.length && !change) {
        label = ({ concept: "正在构思创意方向", storyboard: "正在编排分镜", prompts: "正在撰写逐镜提示词",
            images: "正在准备已确认的图片任务", video: "正在核对视频素材" })[activity.reviewPhase] || label;
    } else if (items.length && done.length === items.length && last?.kind === "model" && state === "thinking") {
        state = "waiting";
        label = "计划已执行完，等待最终回复";
    }
    const next = items.find(item => item.status === "todo");
    const completed = activity?.steps.filter(step => step.completed && step.kind !== "plan" && step !== last).slice(-2) ?? [];
    return { state, label, doing, needs, next, completed, done, total: items.length };
}

function stepTime(ms: number) {
    const seconds = Math.floor(ms / 1000);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function StepLog({ steps, totalMs }: { steps: AssistantActivity["steps"]; totalMs?: number }) {
    const [detailed, setDetailed] = useState(false);
    // Keep all events in sequence while live. A long finished turn can have
    // several model cycles for one operation. Give receipts and issues priority.
    const milestones = totalMs !== undefined && steps.length >= 8
        ? steps.filter(step => step.completed || step.state === "attention" || step.state === "waiting") : [];
    const canSummarize = milestones.length > 0 && steps.length - milestones.length >= 3;
    const summary = canSummarize && !detailed;
    return <>
        {canSummarize && <div className="assistant-log-mode">
            <span>{summary ? "关键操作 · 时间点" : "逐步记录 · 用时"}</span>
            <button type="button" onClick={() => setDetailed(value => !value)}>
                {summary ? `查看逐步记录（${steps.length}）` : "只看关键操作"}
            </button>
        </div>}
        <ol aria-label="处理记录">
            {(summary ? milestones : steps).map(({ label, elapsedMs, state }, index) => {
                const end = steps[index + 1]?.elapsedMs ?? totalMs;
                const duration = end === undefined ? 0 : end - elapsedMs;
                const time = summary ? stepTime(elapsedMs) : duration >= 1000 ? activityDuration(duration) : "";
                return <li key={index} data-state={state}>
                    <span>{label}</span>
                    {time && <span className="canvas-assistant-thinking-time">{time}</span>}
                </li>;
            })}
        </ol>
    </>;
}

/** One live announcement, separate visual timer. The user's disclosure choice survives settlement. */
function waitingForReview(turn: AssistantTurn, media?: NativeTurnStage) {
    const review = turn.creativeReview;
    if (!review || turn.proposalsInvalidated || turn.error || turn.cancelled || turn.clarification || review.hold) return;
    if (review.phase === "images" && media?.state === "done") return "图片已回填，等你确认";
    if (media || !(turn.reply?.trim() || turn.deliveredNodes?.length || turn.change?.createdNodeIds?.length)) return;
    if (review.phase === "concept") return "等你确认创意方向";
    if (review.phase === "storyboard") return "等你确认分镜";
    if (review.phase === "prompts") return "等你确认提示词";
}

export function ThinkingStatusTicker({ latest, activity, turn, mediaStage: nativeStage, reconnecting, segments, open, onOpenChange }: Props) {
    const context = useContext(CanvasCrewContext);
    const snapshot = context?.state;
    const updates = activity?.updates ?? [];
    const latestUpdate = activity?.note || updates.at(-1);
    const drafts = turn && context?.drafts.get(turn.turnId);
    const crew = turn ? snapshot?.turns.get(turn.turnId) : snapshot?.live;
    const rows = crew ? crewRows(crew.jobs) : [];
    const mediaStage = turn && crew?.follow.length ? crewProgress(crew.follow, nativeStage) : nativeStage;
    const showRows = rows.length > 0 && (!turn || open || rows.some(job => !settledCrewJob(job)));
    const [now, setNow] = useState(Date.now);
    const generating = mediaStage?.state === "working";
    const running = generating || (!turn && !!activity);
    useEffect(() => {
        if (!running) return;
        setNow(Date.now());
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [running]);
    const readable = readableAssistantReasoning(segments);
    const steps = turn?.metrics?.activitySteps?.length ? recordedModelSteps(turn.metrics) :
        activity?.steps ?? recordedModelSteps(turn?.metrics);
    const elapsed = turn?.metrics?.totalMs;
    const timed = elapsed !== undefined && Number.isFinite(elapsed) && elapsed >= 0;
    const expandable = Boolean(readable.length || steps.length > (turn ? 0 : 1) || updates.length > (turn ? 0 : 1) ||
        (turn && (drafts?.some(nativeDraftRun) || (rows.length && rows.every(settledCrewJob)))));
    const review = latest && turn ? waitingForReview(turn, mediaStage) : undefined;
    if (turn && !timed && !expandable && !mediaStage && !review) return null;
    const live = !turn ? liveView(activity, now, reconnecting) : null;
    const settled = turn?.cancelled ? "已停止" : turn?.error ? "本轮未完成" :
        turn?.clarification ? "等待确认" : "本轮处理结束";
    const label = review ?? mediaStage?.label ?? live?.label ?? (timed ? settled : "处理过程");
    const state = review ? "waiting" : mediaStage?.state ?? live?.state ?? (turn?.error || turn?.clarification ? "attention" : turn?.cancelled ? "stopped" : "done");
    const end = generating ? now : mediaStage?.completedAt;
    const mediaElapsed = mediaStage?.startedAt && end && end >= mediaStage.startedAt
        ? activityDuration(end - mediaStage.startedAt) : undefined;
    const Icon = state === "stopped" ? CirclePause : state === "attention" ? CircleAlert :
        state === "done" && (timed || mediaStage) ? CircleCheck : Clock3;
    const caption = <>
        {(live || generating) && state !== "attention" ? <DotMatrix /> : <Icon size={live ? 18 : 14} aria-hidden="true" />}
        <span className="canvas-assistant-thinking-label" key={label}>{label}</span>
        {mediaStage ? mediaElapsed && <span className="canvas-assistant-thinking-time" aria-hidden={generating}>
            {generating ? "已用" : "生成用时"} {mediaElapsed}</span> :
            turn ? timed && <span className="canvas-assistant-thinking-time">用时 {elapsed < 1000 ? "不到 1 秒" : activityDuration(elapsed)}</span> :
            activity && <span className="canvas-assistant-thinking-time" aria-hidden="true">{activityDuration(now - activity.startedAt)}</span>}
        {expandable && <ChevronDown size={14} aria-hidden="true" />}
    </>;
    return <div className="canvas-assistant-thinking" data-live={!turn || generating} data-state={state} data-follow={generating || undefined}
        data-testid={readable.length ? "assistant-reasoning" : "assistant-activity"}>
        {live && !open && !live.total && !showRows && live.completed.map((step, index) =>
            <div key={index} className="assistant-progress-completed"><Check size={14} aria-hidden="true" />{step.label}</div>)}
        {live && live.total > 0 && <div className="assistant-progress-plan">制作计划 · {live.done.length}/{live.total}
            {(live.completed.length > 0 || live.done.length > 0) && <span><Check size={13} aria-hidden="true" />{live.completed.at(-1)?.label ?? live.done.at(-1)?.title}</span>}
        </div>}
        <div role={!turn || generating ? "status" : undefined} aria-label={!turn || generating ? "助手工作进度" : undefined}>
            {expandable ? <button type="button" className="canvas-assistant-thinking-status" aria-expanded={open}
                onClick={() => onOpenChange(!open)}>{caption}</button> :
                <div className="canvas-assistant-thinking-status">{caption}</div>}
            {live && <div className="assistant-progress-context">
                {live.needs ? <span>{live.needs.title}{live.needs.note && " · " + live.needs.note}</span> :
                    live.doing && <span>当前 · {live.doing.title}</span>}
                {latestUpdate && state !== "attention" && !reconnecting && <span>{latestUpdate}</span>}
                {live.next && !live.needs && state !== "attention" && <span className="assistant-progress-next">下一步 · {live.next.title}</span>}
            </div>}
            {showRows && <CrewRows rows={rows}/>}
        </div>
        {live && activity?.draftPrompt && !reconnecting && <div className="assistant-live-prompt" aria-label="正在编写的提示词">
            {activity.draftPrompt.text}
        </div>}
        {live && !live.needs && activity && <AssistantWaitNotice key={activity.startedAt} activity={activity} now={now} />}
        {open && expandable ? <div className="canvas-assistant-thinking-details">
            {updates.map((update, i) => !turn && update === latestUpdate ? null : <p key={i}>{update}</p>)}
            {steps.length > 0 && <StepLog steps={steps} totalMs={timed ? elapsed : undefined} />}
            {drafts && drafts.map(draft => {
                const run = nativeDraftRun(draft);
                if (!run || (run.state !== "completed" && run.state !== "failed")) return null;
                const settings = [externalProviderLabel[run.provider], run.modelLabel || run.model, nativeOutputSummary(run)];
                return <div key={draft.node.id}>
                    <p>{settings.filter(Boolean).join(" · ")}</p>
                    <p className="assistant-live-prompt">{run.request?.prompt || draft.node.metadata?.prompt}</p>
                </div>;
            })}
            {readable.map(segment => <p key={segment.id}>{segment.text}</p>)}
        </div> : null}
    </div>;
}
