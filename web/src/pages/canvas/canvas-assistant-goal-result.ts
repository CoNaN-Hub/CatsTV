import type { AssistantGoalProject } from "@/services/api/agent-assistant";
import type { GoalTask, GoalTaskRole, GoalTeam } from "@/services/api/assistant-goal-team";
import { assistantVisibleReply } from "./canvas-assistant-copy";
import { stripClarificationMarker } from "./canvas-assistant-clarification";
import { goalDeliveryRefs } from "./canvas-delivery-reviews";

function approvedDraft(task: GoalTask | undefined): string | undefined {
    if (!task) return;
    const review = task.reviewHistory?.at(-1);
    if (task.media || task.status !== "completed" || review?.approved !== true ||
        review.version !== task.version || review.verification === "failed") return;
    return task.output?.trim() || undefined;
}

/** Internal snapshots are authoritative for what was accepted and written. */
export function canvasAssistantGoalResult(team: GoalTeam | undefined, source: GoalTeam | undefined, textTargetId?: string) {
    if (!team?.tasks?.length) return;
    const inputs = new Set(team.tasks.flatMap(task => task.dependsOn ?? []));
    const prior = new Map(source?.tasks.map(task => [task.id, task]));
    const refs = goalDeliveryRefs(team);
    const priorRefs = source ? goalDeliveryRefs(source) : [];
    const text: { id: string; title: string; output: string; script: boolean }[] = [];
    const nodeIds = new Set<string>();

    for (const task of team.tasks) {
        const before = prior.get(task.id);
        if (task.media) {
            if (task.status === "completed" && task.media.nodeId && task.taskId && task.taskId !== before?.taskId) {
                nodeIds.add(task.media.nodeId);
            }
            continue;
        }
        const output = approvedDraft(task);
        if (!output) continue;
        const bound = refs.filter(ref => ref.task.id === task.id && ref.revision === task.version);
        const previousNodes = priorRefs.filter(ref => ref.task.id === task.id && ref.revision === before?.version);
        const changed = task.version !== before?.version || output !== approvedDraft(before);
        for (const ref of bound) {
            if (changed || !previousNodes.some(previous => previous.nodeId === ref.nodeId)) nodeIds.add(ref.nodeId);
        }
        const publicDelivery = textTargetId ? bound.some(ref => ref.nodeId === textTargetId) : !bound.length;
        if (publicDelivery && !inputs.has(task.id) && changed) {
            text.push({ id: task.id, title: task.title, output, script: task.deliveryKind === "script" });
        }
    }
    return { text, nodeIds: [...nodeIds] };
}

export function assistantPublicDecision(reply: string) {
    const content = stripClarificationMarker(assistantVisibleReply(reply));
    return [...content.matchAll(/<user_action>\s*([\s\S]*?)\s*<\/user_action>/gi)]
        .map(([, text]) => text.trim()).filter(Boolean).join("\n\n");
}

export function assistantPublicOpening(reply: string) {
    const content = stripClarificationMarker(assistantVisibleReply(reply));
    const prose = content.replace(/<user_action\s*>[\s\S]*?(?:<\/user_action\s*>|$)/gi, "").trim();
    return /^(?:[\[{]|(?:```|~~~)\s*(?:json)?(?:\s|$))/i.test(prose) ? "" : prose;
}

const projectTaskRoles: Record<AssistantGoalProject["tasks"][number]["kind"], GoalTaskRole> = {
    analysis: "generalist", text: "writer", markdown: "writer", script: "director",
    image: "visual", video: "editor", audio: "sound",
};

export function assistantDispatchTask(team?: GoalTeam, project?: AssistantGoalProject) {
    const task = team?.tasks.find(item => item.role !== "reviewer" && item.title?.trim());
    if (task) return { title: task.title, role: task.role };
    const projectTask = project?.tasks.find(item => item.kind !== "analysis" && item.title?.trim());
    return projectTask ? { title: projectTask.title, role: projectTaskRoles[projectTask.kind] || "generalist" as const } : undefined;
}

export function assistantDispatchFallback(hasTask: boolean) {
    return hasTask ? "我先安排这项创作，完成后会把结果放到画布上。" : "我先按这个方向做，完成后会在这里交付。";
}
