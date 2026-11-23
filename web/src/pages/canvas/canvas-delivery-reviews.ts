import type { AssistantTurn } from "@/services/api/agent-assistant-turn";
import type { GoalTask } from "@/services/api/assistant-goal-team";

export type DeliveryReview = { task: GoalTask };
type ReviewTurn = AssistantTurn & { undone?: boolean };

export function canvasDeliveryReviews(turns: readonly ReviewTurn[], canvasId: string) {
    const reviews = new Map<string, DeliveryReview>();
    for (const turn of turns) {
        if (turn.undone) continue;
        const change = turn.change;
        const changes = change?.canvasChanges?.length ? change.canvasChanges.filter(item => item.canvasId === canvasId) : change ? [change] : [];
        if (change?.canvasChanges?.length && !changes.length) continue;
        const created = changes.flatMap(item => item.createdNodeIds ?? []);
        const written = new Set([...created, ...changes.flatMap(item => item.updatedNodeIds ?? [])]);
        const deleted = new Set(changes.flatMap(item => item.deletedNodeIds ?? []));
        for (const nodeId of deleted) reviews.delete(nodeId);
        for (const nodeId of created) reviews.delete(nodeId);
        const editedNode = turn.goalRevision?.editedNode;
        if (editedNode) reviews.delete(editedNode.nodeId);

        const team = turn.agentMode === "super" ? turn.goalTeam : undefined;
        const bindings = team?.nodeBindings ?? [];
        for (const binding of bindings) {
            if (deleted.has(binding.nodeId) || bindings.some(other => other !== binding && other.nodeId === binding.nodeId)) continue;
            // Later snapshots can carry forward bindings for deliveries they did not change.
            if (!written.has(binding.nodeId) && editedNode?.nodeId !== binding.nodeId && change) continue;
            reviews.delete(binding.nodeId);
            const task = team?.tasks.find(item => item.id === binding.taskId && item.version === binding.version);
            const latest = task?.reviewHistory?.at(-1);
            if (task?.status === "completed" && task.output && latest?.approved && latest.version === task.version) {
                reviews.set(binding.nodeId, { task });
            }
        }
    }
    return reviews;
}

export function reviewForDelivery(reviews: ReadonlyMap<string, DeliveryReview>, nodeId: string, content: unknown) {
    const review = reviews.get(nodeId);
    return review && review.task.output === content ? review : undefined;
}
