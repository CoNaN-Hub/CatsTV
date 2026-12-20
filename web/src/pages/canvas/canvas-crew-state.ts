import type { CanvasAgentWork } from "@/components/canvas/canvas-agent-motion";
import type { AssistantGoalProject, AssistantTurn } from "@/services/api/agent-assistant";
import type { CanvasNodeData } from "@/types/canvas";
import type { NativeTurnDrafts } from "../chat/chat-native-drafts";
import { activeCrewJob, changedNodes, liveCrewJobs, projectJobs, teamJobs, writeJobs, type CrewJob } from "./canvas-crew-jobs";
import { nativeCrewJobs, orderCrewJob, type OrderCard } from "./canvas-crew-media";
import type { CanvasAssistantController } from "./use-canvas-assistant";

export type CrewRun = Pick<CanvasAssistantController, "sessionId" | "canvasId" | "pendingAgentMode" | "activeTurnId" |
    "streaming" | "awaitingReceipt" | "activity" | "goalTeam" | "pendingSelectedNodeIds" | "pendingAttachments">;
export type CrewTurn = { jobs: CrewJob[]; follow: CrewJob[] };
export type CrewSnapshot = {
    live?: CrewTurn;
    liveId?: string;
    turns: Map<string, CrewTurn>;
    badges: Map<string, CrewJob>;
};

type Input = {
    assistant: CrewRun;
    turns: readonly (AssistantTurn & { undone?: boolean })[];
    nodes: ReadonlyMap<string, CanvasNodeData>;
    projects: readonly AssistantGoalProject[];
    presence: readonly CanvasAgentWork[];
    drafts: ReadonlyMap<string, NativeTurnDrafts>;
    editable: boolean;
    orders: readonly OrderCard[];
};

function bindJobs(primary: CrewJob[], secondary: CrewJob[]) {
    if (!primary.length) return secondary;
    if (!secondary.length) return primary;
    const bound = new Set(primary.map(job => job.nodeId).filter(Boolean));
    return [...secondary.filter(job => !job.nodeId || !bound.has(job.nodeId)), ...primary];
}

export function projectCanvasCrew({ assistant, turns, nodes, projects, presence, drafts, editable, orders }: Input): CrewSnapshot {
    const { canvasId, sessionId } = assistant;
    const live = assistant.pendingAgentMode === "super" && (assistant.streaming || assistant.awaitingReceipt);
    const result: CrewSnapshot = { turns: new Map(), badges: new Map(), liveId: live ? assistant.activeTurnId : undefined };
    const work = new Map(presence.map(item => [item.key, item]));
    const independent = new Map<string, CrewJob[]>();
    const summaries = new Set<string>();
    const available = new Set(turns.filter(t => !t.undone).map(t => t.turnId));
    for (const project of projects) {
        if (project.canvasId !== canvasId || project.sessionId !== sessionId) continue;
        if (project.summaryTurnId) summaries.add(project.summaryTurnId);
        const owner = project.latestTurnId && (available.has(project.latestTurnId) || project.latestTurnId === result.liveId)
            ? project.latestTurnId : project.sourceTurnId;
        const jobs = projectJobs(project, work);
        independent.set(owner, [...(independent.get(owner) ?? []), ...jobs]);
    }
    const orderJobs = new Map<string, CrewJob[]>();
    for (const card of orders) {
        const jobs = orderJobs.get(card.ownerTurnId) ?? [];
        jobs.push(orderCrewJob(card));
        orderJobs.set(card.ownerTurnId, jobs);
    }
    function place(jobs: CrewJob[]) {
        for (const job of jobs) {
            if (!job.nodeId || !nodes.has(job.nodeId)) continue;
            // One foreground owner per node. A terminal receipt cannot erase a
            // later task and a selected reference cannot cover an active worker.
            if (activeCrewJob(job) || job.state === "confirm") {
                if (job.role !== "super" || !result.badges.has(job.nodeId)) result.badges.set(job.nodeId, job);
            }
        }
    }
    const latest = turns.findLast(t => !t.goalSummaryId && !summaries.has(t.turnId));
    for (const turn of turns) {
        if (turn.agentMode !== "super" || turn.undone || turn.cancelled || turn.error || summaries.has(turn.turnId) || turn.goalSummaryId) continue;
        const local = drafts.get(turn.turnId);
        const media = local && !turn.clarification
            ? nativeCrewJobs(local, editable && !turn.proposalsInvalidated && turn === latest) : [];
        const follow = bindJobs([...media, ...(orderJobs.get(turn.turnId) ?? [])], independent.get(turn.turnId) ?? []);
        const team = teamJobs(turn.goalTeam, false);
        const writes = writeJobs(changedNodes(turn, canvasId), nodes);
        const jobs = bindJobs(follow, bindJobs(team, writes));
        if (jobs.length) result.turns.set(turn.turnId, { jobs, follow });
        place(follow);
    }
    if (live) {
        const references = [...assistant.pendingSelectedNodeIds,
            ...assistant.pendingAttachments.flatMap(file => file.nodeId ? [file.nodeId] : [])];
        const liveJobs = liveCrewJobs(canvasId, nodes, assistant.activity, assistant.goalTeam, references, assistant.awaitingReceipt);
        const follow = result.liveId && independent.get(result.liveId) || [];
        const jobs = bindJobs(follow, liveJobs);
        result.live = { jobs, follow };
        place(jobs);
    }
    return result;
}
