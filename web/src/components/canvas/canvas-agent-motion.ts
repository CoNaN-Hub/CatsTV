import { cubicBezier } from "motion";
import type { AssistantGoalTask } from "@/services/api/agent-assistant";
import type { AssistantGoalCollaborationEvent } from "@/services/api/assistant-goal-collaboration";
import type { GoalTaskRole } from "@/services/api/assistant-goal-team";
import type { CanvasNodeData, Position } from "@/types/canvas";

type Placeholder = Extract<AssistantGoalCollaborationEvent, { type: "goal.node_placeholder" }>;
type Presence = Extract<AssistantGoalCollaborationEvent, { type: "task.presence" }>;
type Phase = Presence["phase"];

export type AgentNodeBounds = Pick<CanvasNodeData, "position" | "width" | "height">;
export type CanvasAgentWork = {
    key: string;
    projectId: string;
    taskId: string;
    title?: string;
    revision?: number;
    placeholder?: Placeholder;
    targetNodeId?: string;
    phase?: Phase;
    role: GoalTaskRole;
    bubbleText: string;
};

const phaseText = {
    reading: "在看参考资料…",
    writing: "正在写这张卡…",
    layout: "在排位置…",
    polishing: "核对细节中…",
    done: "交付好了",
} satisfies Record<Phase, string>;

const roles = new Set<string>(["writer", "director", "visual", "editor", "sound", "layout", "generalist", "reviewer"]);
const hiddenRoles = new Set(["reviewer", "analysis"]);

function isHiddenRole(role: string | undefined) {
    return role !== undefined && hiddenRoles.has(role);
}

export function canvasAgentTaskKey(projectId: string, taskId: string) {
    return JSON.stringify([projectId, taskId]);
}

const PROJECT_ROLES = {
    analysis: "reviewer", text: "writer", markdown: "writer", script: "director",
    image: "visual", video: "editor", audio: "sound",
} satisfies Record<AssistantGoalTask["kind"], GoalTaskRole>;

export function canvasGoalTaskAvatar(kind: AssistantGoalTask["kind"]): GoalTaskRole {
    return PROJECT_ROLES[kind];
}

function phaseBubble(phase: Phase, text: string | undefined) {
    const compact = phase === "polishing" ? phaseText.polishing : text?.replace(/\s+/g, " ").trim() || phaseText[phase];
    const letters = Array.from(compact);
    return letters.length > 12 ? letters.slice(0, 11).join("") + "…" : compact;
}

export function collectCanvasAgentWork(
    events: readonly AssistantGoalCollaborationEvent[],
    tasks: ReadonlyMap<string, AssistantGoalTask>,
    nodes: ReadonlyMap<string, AgentNodeBounds>,
): CanvasAgentWork[] {
    const grouped = new Map<string, { placeholder?: Placeholder; presence?: Presence }>();
    for (const event of events) {
        const key = canvasAgentTaskKey(event.projectId, event.taskId);
        const entry = grouped.get(key) ?? {};
        if (event.type === "goal.node_placeholder") entry.placeholder = event;
        if (event.type === "task.presence") entry.presence = event;
        grouped.set(key, entry);
    }
    return Array.from(grouped, ([key, { placeholder, presence }]): CanvasAgentWork | null => {
        const event = presence ?? placeholder!;
        const task = tasks.get(key);
        if (task?.revision !== undefined && event.revision !== undefined && task.revision > event.revision) return null;
        // Polling the goal list can lag behind a retry already advertised by the stream.
        const currentTask = task && (event.revision === undefined || task.revision === undefined || task.revision === event.revision)
            ? task : undefined;
        const role = task ? canvasGoalTaskAvatar(task.kind) : presence?.agentIconKey ?? placeholder?.role;
        if (isHiddenRole(role) || isHiddenRole(placeholder?.role) || isHiddenRole(presence?.agentIconKey) ||
            currentTask?.status === "failed" || currentTask?.status === "blocked") return null;
        const phase = currentTask?.status === "completed" ? "done" : presence?.phase;
        const finished = phase === "done";
        const targetNodeId = finished
            ? currentTask?.output?.nodeId ?? presence?.targetNodeId ?? placeholder?.targetNodeId ?? currentTask?.targetNodeId
            : presence?.targetNodeId ?? placeholder?.targetNodeId ?? currentTask?.targetNodeId ?? currentTask?.output?.nodeId;
        const ghost = finished || (targetNodeId && nodes.has(targetNodeId)) ? undefined : placeholder;
        if (!ghost && !phase) return null;
        return {
            key, projectId: event.projectId, taskId: event.taskId, revision: event.revision,
            title: placeholder?.title ?? currentTask?.title,
            role: role === "image" ? "visual" : role && roles.has(role) ? role as GoalTaskRole : "writer",
            placeholder: ghost, targetNodeId, phase,
            bubbleText: phase ? phaseBubble(phase, phase === presence?.phase ? presence.bubbleText : undefined) : "",
        };
    }).filter((item): item is CanvasAgentWork => item !== null);
}

export function layoutCanvasAgentPlaceholders(
    work: readonly CanvasAgentWork[],
    previous: ReadonlyMap<string, AgentNodeBounds>,
    nodes: ReadonlyMap<string, AgentNodeBounds>,
    center: Position,
): Map<string, AgentNodeBounds> {
    const placeholders = work.filter(item => item.placeholder);
    const layout = new Map<string, AgentNodeBounds>();
    for (const { key } of placeholders) {
        const old = previous.get(key);
        if (old) layout.set(key, old);
    }
    if (layout.size === placeholders.length) return layout;
    const width = 240, height = 128, gap = 56;
    const occupied = [...nodes.values(), ...layout.values()];
    let slot = 0;
    for (const { key } of placeholders) {
        if (layout.has(key)) continue;
        let position: Position;
        do {
            position = {
                x: center.x - width - gap / 2 + slot % 2 * (width + gap),
                y: center.y - height / 2 + Math.floor(slot / 2) * (height + gap),
            };
            slot += 1;
        } while (occupied.some(box =>
            position.x < box.position.x + box.width + gap / 2 && position.x + width + gap / 2 > box.position.x &&
            position.y < box.position.y + box.height + gap / 2 && position.y + height + gap / 2 > box.position.y,
        ));
        const bounds = { position, width, height };
        layout.set(key, bounds);
        occupied.push(bounds);
    }
    return layout;
}

export const AGENT_WIND_UP_MS = 120;
export const AGENT_FLIGHT_MS = 600;
export const AGENT_STAGGER_MS = 150;
export const AGENT_HOP_MS = 400;
export const AGENT_DONE_HOLD_MS = 400;

const easeFlight = cubicBezier(0.22, 1, 0.36, 1);

export function agentFlightFrame(start: Position, end: Position, progress: number, hop = false) {
    const t = easeFlight(progress);
    const rise = Math.min(hop ? 84 : 220, Math.max(hop ? 52 : 130, Math.abs(end.x - start.x) * 0.28));
    const controlY = (start.y + end.y) / 2 - rise;
    return {
        x: start.x + (end.x - start.x) * t,
        y: (1 - t) ** 2 * start.y + 2 * (1 - t) * t * controlY + t ** 2 * end.y,
        scale: 1 + (hop ? 0.15 : 0.28) * Math.sin(Math.PI * progress),
    };
}
