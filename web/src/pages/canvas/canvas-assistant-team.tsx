import { useEffect, useState } from "react";
import { Check, ChevronRight, CircleAlert, Clock3, GitBranch, LoaderCircle, MessageSquare, RotateCcw, ScanEye, Square, Undo2, Workflow } from "lucide-react";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import writerAvatar from "@/assets/agent-avatars/writer.png";
import directorAvatar from "@/assets/agent-avatars/director.png";
import visualAvatar from "@/assets/agent-avatars/visual.png";
import editorAvatar from "@/assets/agent-avatars/editor.png";
import soundAvatar from "@/assets/agent-avatars/sound.png";
import reviewerAvatar from "@/assets/agent-avatars/reviewer.png";
import type { AssistantMode, GoalTask, GoalTaskRole, GoalTaskStatus, GoalTeam, SpecialistWrite } from "@/services/api/assistant-goal-team";
import { specialistLayoutRevisions, type AssistantTurnStatus } from "./canvas-assistant-recovery";
import "./canvas-assistant-avatars.css";

const ROLES = {
    writer: { label: "编剧", avatar: writerAvatar },
    director: { label: "导演", avatar: directorAvatar },
    visual: { label: "视觉设计", avatar: visualAvatar },
    editor: { label: "剪辑", avatar: editorAvatar },
    sound: { label: "声音设计", avatar: soundAvatar },
    reviewer: { label: "审片", avatar: reviewerAvatar },
    layout: { label: "画布排版", avatar: visualAvatar },
    generalist: { label: "通用专员", avatar: writerAvatar },
} satisfies Record<GoalTaskRole, { label: string; avatar: string }>;

function AgentAvatar({ role, state, live, reaction = 0 }: {
    role: GoalTaskRole; state: GoalTaskStatus | "idle"; live?: boolean; reaction?: number;
}) {
    return <span className="canvas-team-avatar" data-role={role} data-state={state}
        data-live={live || undefined} data-reaction={reaction || undefined} aria-hidden="true">
        <span className="canvas-team-pose" key={reaction}>
            <span className="canvas-team-frame">
                <img src={ROLES[role]?.avatar ?? writerAvatar} width={64} height={16} alt="" draggable={false} />
            </span>
        </span>
    </span>;
}

function WelcomeAgent({ role }: { role: GoalTaskRole }) {
    const [reaction, setReaction] = useState(0);
    useEffect(() => {
        if (!reaction) return;
        const timer = window.setTimeout(() => setReaction(0), 800);
        return () => window.clearTimeout(timer);
    }, [reaction]);
    return <button type="button" className="canvas-team-greeting" title={ROLES[role].label}
        aria-label={`和${ROLES[role].label}打招呼`} onClick={() => setReaction(value => value + 1)}>
        <AgentAvatar role={role} state="idle" reaction={reaction} />
    </button>;
}

const TASK_STATUS = {
    pending: { label: "待开始", Icon: Clock3 },
    running: { label: "进行中", Icon: LoaderCircle },
    reviewing: { label: "独立验收中", Icon: ScanEye },
    revising: { label: "修改中", Icon: RotateCcw },
    completed: { label: "已交付", Icon: Check },
    failed: { label: "失败", Icon: CircleAlert },
    blocked: { label: "受阻", Icon: GitBranch },
    cancelled: { label: "已停止", Icon: Square },
} satisfies Record<GoalTaskStatus, { label: string; Icon: typeof Check }>;

const TEAM_STATUS: Record<GoalTeam["status"], string> = {
    running: "专员协作中", completed: "专员交付记录", failed: "有分工未完成", cancelled: "协作已停止",
};

export function AgentModePicker({ mode, onChange, disabled }: { mode: AssistantMode; onChange: (mode: AssistantMode) => void; disabled: boolean }) {
    return <SegmentedControl<AssistantMode>
        ariaLabel="助手模式" size="sm" className="canvas-agent-mode" value={mode} onChange={onChange}
        options={[
            { value: "chat", label: "普通对话", icon: <MessageSquare size={14} aria-hidden="true" />, disabled },
            { value: "super", label: "Super Agent", icon: <Workflow size={14} aria-hidden="true" />, disabled },
        ]}
    />;
}

export function GoalTeamWelcome({ onExample }: { onExample: (goal: string) => void }) {
    return <div className="canvas-assistant-empty canvas-team-welcome">
        <div className="canvas-team-illustration">
            <div className="canvas-team-branches" role="group" aria-label="创作专员">
                <WelcomeAgent role="director" />
                <WelcomeAgent role="visual" />
                <WelcomeAgent role="writer" />
            </div>
        </div>
        <h3>这次创作要达成什么目标？</h3>
        <p>Super Agent 会按目标派工。专员的交付会经过独立验收，需要修改时自动返工。</p>
        <button type="button" className="canvas-team-example" onClick={() => onExample("把我的创意整理成 30 秒短片方案，交付剧本、分镜和声音设计。")}>
            试试 30 秒短片方案 <ChevronRight size={13} aria-hidden="true" />
        </button>
    </div>;
}

const REWORK_REASON = {
    requested: "按新要求修改", dependency_changed: "上游交付已变更，重新执行", review_feedback: "按验收意见修改",
};

export function TaskReviews({ task }: { task: GoalTask }) {
    if (!task.reviewHistory?.length) return null;
    const label = task.media ? "媒体验收记录" : "独立验收记录";
    return <section className="canvas-team-reviews" aria-label={task.title + "的" + label}>
        <strong><AgentAvatar role="reviewer" state="completed" />{label}</strong>
        <ol>{task.reviewHistory.map((review, index) => <li key={index}>
            <span>第 {review.version} 稿 · {review.verification === "unchecked" ? review.approved ? "必验项通过，部分未核实" : "未核实"
                : review.approved ? "通过" : review.source === "rules" ? task.media ? "媒体验收未通过" : "规则预检未通过" : "退回修改"}</span>
            {review.feedback ? <p>{review.feedback}</p> : null}
            {review.unchecked?.map(item => <p key={item.id}>未核实 · {item.id} · {item.reason}</p>)}
        </li>)}</ol>
    </section>;
}

type GoalTeamProgressProps = {
    team?: GoalTeam;
    live?: boolean;
    onReviseTask?: (task: GoalTask) => void;
    specialistWrites?: SpecialistWrite[];
    undoStatus?: AssistantTurnStatus["specialistUndo"];
    undoDisabled?: boolean;
    onUndoSpecialist?: (taskId: string, revision: number) => void;
};

export function GoalTeamProgress({ team, live = false, onReviseTask, specialistWrites, undoStatus, undoDisabled, onUndoSpecialist }: GoalTeamProgressProps) {
    if (!Array.isArray(team?.tasks) || !team?.tasks.length) return null;
    const titles = new Map(team.tasks.map(task => [task.id, task.title]));
    const executing = live && team.status === "running";
    const showRounds = team.tasks.some(task => (task.round ?? 1) > 1);
    const delivered = team.tasks.filter(task => task.status === "completed").length;
    return <section className="canvas-team-card" aria-label="专员协作进度">
        <header className="canvas-team-header">
            <Workflow size={16} aria-hidden="true" />
            <strong>{live && team.status === "completed" ? "等待主助手复核" : TEAM_STATUS[team.status]}</strong>
            <span className="canvas-team-count" role="status">{delivered} / {team.tasks.length} 已交付</span>
        </header>
        <ol className="canvas-team-tasks">{team.tasks.map((task, index) => {
            const round = task.round ?? 1;
            const startsRound = showRounds && (index === 0 || round !== (team.tasks[index - 1].round ?? 1));
            const label = ROLES[task.role]?.label ?? "专员";
            const state = TASK_STATUS[task.status];
            const StateIcon = state?.Icon;
            const latestReview = task.reviewHistory?.at(-1);
            const accepted = task.status === "completed" && latestReview?.approved === true && latestReview.version === task.version;
            const unchecked = latestReview?.version === task.version && latestReview?.verification === "unchecked";
            const statusLabel = accepted ? unchecked ? "部分未核实" : "验收通过"
                : task.status === "failed" && unchecked ? "未核实" : task.status === "reviewing" && task.reviewHistory?.length ? "重新验收中" : state?.label;
            const revisions = [...specialistLayoutRevisions(specialistWrites, task.id)].sort(([a], [b]) => b - a);
            return <li key={task.id} className="canvas-team-task">
                {startsRound ? <div className="canvas-team-round">第 {round} 轮分工</div> : null}
                <details data-goal-discussion-task={task.id}>
                    <summary>
                        <AgentAvatar role={task.role} state={task.status} live={executing} />
                        <span className="canvas-team-task-heading">
                            <span className="canvas-team-role">{label}{task.version ? ` · 第 ${task.version} 稿` : ""}</span>
                            <strong>{task.title}</strong>
                        </span>
                        <span className="canvas-team-status" data-status={task.status} data-approved={(accepted && !unchecked) || undefined} data-live={executing || undefined}>
                            {executing && task.status === "reviewing"
                                ? <AgentAvatar role="reviewer" state="reviewing" live />
                                : StateIcon && <StateIcon size={12} aria-hidden="true" />}
                            {statusLabel}
                        </span>
                        <ChevronRight className="canvas-team-chevron" size={12} aria-hidden="true" />
                    </summary>
                    <div className="canvas-team-details">
                        <p>{task.instruction}</p>
                        {task.reworkReason ? <p className="canvas-team-rework"><RotateCcw size={13} aria-hidden="true" />{REWORK_REASON[task.reworkReason]}</p> : null}
                        {task.dependsOn?.length ? <p className="canvas-team-dependencies"><GitBranch size={13} aria-hidden="true" />依赖任务 · {task.dependsOn.map(id => (titles.get(id) || id) + (task.dependencyVersions?.[id] ? `（第 ${task.dependencyVersions[id]} 稿）` : "")).join("、")}</p> : null}
                        <TaskReviews task={task} />
                        {task.output ? <div className="canvas-team-output"><strong>{task.media ? "制作说明" : "专员交付"}</strong><p>{task.output}</p></div> : null}
                        {revisions.map(([revision, undone]) => {
                            const status = undoStatus?.taskId === task.id && undoStatus.revision === revision ? undoStatus : undefined;
                            if (undone) return <p key={revision} role="status">第 {revision} 稿的画布改动已撤销</p>;
                            if (!onUndoSpecialist || live) return null;
                            return <div key={revision}>
                                <button type="button" className="canvas-team-revise" disabled={undoDisabled} aria-busy={status?.pending || undefined}
                                    onClick={() => onUndoSpecialist(task.id, revision)}><Undo2 size={13} aria-hidden="true" />撤销第 {revision} 稿的画布改动</button>
                                {status?.error ? <p className="canvas-team-error" role="status">{status.error}</p> : null}
                            </div>;
                        })}
                        {accepted && !task.media && onReviseTask ? <button type="button" className="canvas-team-revise" onClick={() => onReviseTask(task)}><RotateCcw size={13} aria-hidden="true" />修改并复检</button> : null}
                        {task.error ? <p className="canvas-team-error">{task.error}</p> : null}
                    </div>
                </details>
            </li>;
        })}</ol>
    </section>;
}
