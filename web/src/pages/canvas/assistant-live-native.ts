import { audioSlotForTitle, mediaKind } from "@/lib/canvas/media-slots";
import type { AssistantGenerationPreferences, AssistantMediaPreference } from "@/lib/canvas/assistant-generation-preferences";
import type { AgentTurnEnd, AssistantTurn } from "@/services/api/agent-assistant";
import type { CanvasNodeData, CanvasCreationSettings, CanvasConnection, CanvasNativeCreationRun } from "@/types/canvas";
import { resourceIdFromStorageKey } from "@/services/api/resources";
import type { CanvasRun } from "./canvas-assistant-recovery";

// The final job may be admitted after the observer already saw an empty
// queue. Wake that reader only. Receipt data never grants a dispatch ticket.
const receiptReaders = new Set<(canvasId: string, turnId: string, jobId: string) => void>();

export function subscribeNativeImageReceipts(canvasId: string, turnId: string, refresh: () => void) {
    const seen = new Set<string>();
    const reader = (canvas: string, source: string, job: string) => {
        if (canvas !== canvasId || source !== turnId || seen.has(job)) return;
        seen.add(job);
        refresh();
    };
    receiptReaders.add(reader);
    return () => { receiptReaders.delete(reader); };
}

export function notifyNativeImageReceipt(canvasId: string, run: CanvasNativeCreationRun) {
    if (!run.request || !run.assistantTurnId || run.kind !== "image" || !run.id) return;
    for (const read of receiptReaders) read(canvasId, run.assistantTurnId, run.id);
}

function sameChoice(a: AssistantMediaPreference | undefined, b: AssistantMediaPreference | undefined) {
    return a?.model.startsWith("local-") && a.model === b?.model && a.size === b.size && a.resolution === b.resolution &&
        (a.durationSeconds || 0) === (b.durationSeconds || 0) && a.thinking === b.thinking && a.voice === b.voice &&
        Object.keys(a.modelParams || {}).length === Object.keys(b.modelParams || {}).length &&
        Object.entries(a.modelParams || {}).every(([k, v]) => b.modelParams?.[k] === v);
}

// Never reconstruct this capability from saved chat, draft text or node status.
// Only the submitter of a live request holds it, including under a React remount.
export function liveNativeDispatch(canvasId: string, run: CanvasRun, end: AgentTurnEnd, prefs: AssistantGenerationPreferences,
    controller: AbortController, requestId: string) {
    const { turnId, sessionId, nativeExecution: execution, change } = end;
    if (!canvasId || !sessionId || !turnId || !execution || !change || controller.signal.aborted ||
        run.requestId !== requestId || run.controller !== controller || run.sessionId !== sessionId ||
        run.recovery?.turnId !== turnId || run.recovery.sessionId !== sessionId || run.recovery.knownTurnIds.includes(turnId) ||
        run.pendingAgentMode !== "super" || run.pendingPermissionMode === "read-only" || end.agentMode !== "super" ||
        end.permissionMode === "read-only" || end.error || end.cancelled || end.clarification || end.continuationId ||
        end.proposalsInvalidated || end.proposals?.length || end.scriptProposals?.length || run.supplements.length) return;
    const { kind, nodeIds, prompts, frames } = execution;
    const slot = execution.slot || (kind === "audio" ? undefined : kind);
    const local = change.canvasChanges?.length ? change.canvasChanges.find(item => item.canvasId === canvasId) : change;
    if (!local || local.revisionAfter <= local.revisionBefore || !slot || mediaKind(slot) !== kind ||
        !sameChoice(prefs[slot], end.nativeMedia?.[slot]) || !Array.isArray(nodeIds) || !Array.isArray(prompts) ||
        !nodeIds.length || nodeIds.length > 24 || new Set(nodeIds).size !== nodeIds.length || nodeIds.length !== prompts.length ||
        nodeIds.length !== local.createdNodeIds?.length || nodeIds.some((id, i) => !id || id !== local.createdNodeIds?.[i] ||
            typeof prompts[i] !== "string" || !prompts[i].trim() || local.deletedNodeIds?.includes(id))) return;
    const review = end.creativeReview;
    if (review && (review.hold || !review.sourceTurnId || (kind === "image" ? review.phase !== "images" :
        kind !== "video" || review.phase !== "video" || !frames))) return;
    if (frames && (kind !== "video" || !review?.frames || frames.length !== nodeIds.length ||
        frames.length !== review.frames.length || frames.some((frame, i) => !frame.nodeId || !frame.resourceId ||
            frame.nodeId !== review.frames?.[i].nodeId || frame.resourceId !== review.frames[i].resourceId))) return;
    const claimed = new Set<string>();
    const current = () => !controller.signal.aborted && run.requestId === requestId && run.sessionId === sessionId &&
        run.turns.at(-1)?.turnId === turnId && !run.turnStatus[turnId]?.undone && !run.turnStatus[turnId]?.undoing;
    return {
        nodeIds,
        forNode(id: string, turn: AssistantTurn & { undone?: boolean }, node: CanvasNodeData, reference?: ReviewedReference) {
            const index = nodeIds.indexOf(node.id);
            const meta = node.metadata;
            if (id !== canvasId || turn.turnId !== turnId || turn.proposalsInvalidated || turn.undone || turn.cancelled ||
                turn.error || turn.clarification || !current() || index < 0 || kind !== node.type ||
                (kind === "audio" && audioSlotForTitle(node.title || "") !== slot) ||
                !sameChoice(prefs[slot], turn.nativeMedia?.[slot]) || !meta || meta.locked || meta.nativeCreation ||
                meta.taskId || meta.storageKey || meta.content || meta.prompt?.trim() !== prompts[index]) return;
            if (frames && (!reference || frames[index].resourceId !==
                (reference.firstFrame?.resourceId || reference.referenceResourceId))) return;
            const permit = { queueReason: undefined as string | undefined, reference, claim() {
                if (permit.queueReason || !current() || claimed.has(node.id)) return false;
                claimed.add(node.id);
                return true;
            } };
            return permit;
        },
    };
}

export type LiveNativeDispatch = NonNullable<ReturnType<typeof liveNativeDispatch>>;

type ReviewedReference = Pick<CanvasCreationSettings, "firstFrame" | "referenceResourceId">;

export function reviewedReference(turn: AssistantTurn, provider: string | undefined, id: string, ids: string[],
    nodes: Map<string, CanvasNodeData>, edges: CanvasConnection[], boundImage?: string): ReviewedReference | undefined {
    const review = turn.creativeReview;
    if (review?.phase !== "video" || !review.sourceTurnId || !review.frames || review.frames.length !== ids.length) return;
    const frame = review.frames[ids.indexOf(id)];
    if (!frame?.resourceId || (boundImage && frame.nodeId !== boundImage)) return;
    const source = nodes.get(frame.nodeId);
    const meta = source?.metadata;
    if (source?.type !== "image" || meta?.status !== "success" || resourceIdFromStorageKey(meta.storageKey) !== frame.resourceId ||
        (meta.nativeCreation && (meta.nativeCreation.state !== "completed" || meta.nativeCreation.assistantTurnId !== review.sourceTurnId)) ||
        edges.some(edge => edge.toNodeId === id && edge.fromNodeId !== frame.nodeId && nodes.get(edge.fromNodeId)?.type === "image")) return;
    if (provider === "pippit") return { referenceResourceId: frame.resourceId };
    if (provider === "lovart" && meta.externalCreation?.provider === "lovart" && meta.externalCreation.runId) {
        return { firstFrame: { jobId: meta.externalCreation.runId, resourceId: frame.resourceId } };
    }
}
