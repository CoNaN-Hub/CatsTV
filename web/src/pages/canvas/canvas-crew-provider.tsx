import { useQueries } from "@tanstack/react-query";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { AssistantGoalProject } from "@/services/api/agent-assistant";
import { refreshLocalCanvasProjectIfChanged } from "@/services/local-workspace-repository";
import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";
import { useNativeTurnDrafts, type ChatNativeGeneration } from "../chat/chat-native-drafts";
import { AssistantNativeSubmission } from "./assistant-native-submission";
import type { LiveNativeDispatch } from "./assistant-live-native";
import { canvasAssistantGenerationRows, canvasGenerationStage } from "./canvas-assistant-node-generation-state";
import { CanvasCrewContext } from "./canvas-crew-context";
import type { OrderCard } from "./canvas-crew-media";
import { projectCanvasCrew } from "./canvas-crew-state";
import { withDeliveryUndoState } from "./canvas-delivery-reviews";
import { assistantProductionStatusQuery } from "./use-assistant-production-status";
import { useCanvasAgentMotion } from "./use-canvas-agent-motion";
import type { CanvasAssistantController } from "./use-canvas-assistant";

type Props = {
    children: ReactNode;
    enabled: boolean;
    local: boolean;
    editable: boolean;
    nativeGeneration?: ChatNativeGeneration;
    assistant: CanvasAssistantController;
    projects: AssistantGoalProject[];
    nodes: CanvasNodeData[];
    nodeById: ReadonlyMap<string, CanvasNodeData>;
    connections: CanvasConnection[];
    runningProposalIds: ReadonlySet<string>;
};

// The existing conversation, node chips and moving cats share one query per
// producing turn. No second channel poll or independent progress clock.
export function CanvasCrewProvider({ children, enabled, local, editable, nativeGeneration, assistant, projects, nodes, nodeById, connections, runningProposalIds }: Props) {
    const { canvasId, turns, turnStatus, handledProposals, activity, streaming, awaitingReceipt } = assistant;
    const presence = useCanvasAgentMotion(canvasId, enabled && local, projects, nodeById);
    const receipt = (streaming || awaitingReceipt) && activity?.canvas;
    useEffect(() => {
        if (enabled && local && receipt && receipt.canvasId === canvasId) void refreshLocalCanvasProjectIfChanged(canvasId);
    }, [enabled, local, canvasId, receipt]);

    const history = useMemo(() => withDeliveryUndoState(turns, turnStatus), [turns, turnStatus]);
    const [blocked, setBlocked] = useState<{ dispatch: LiveNativeDispatch; reason: string }>();
    const latest = turns.at(-1);
    const dispatch = latest && local && editable && nativeGeneration?.enabled ? turnStatus[latest.turnId]?.dispatch : undefined;
    const drafts = useNativeTurnDrafts(assistant, nodes, connections, enabled, dispatch, blocked);
    const rows = useMemo(() => enabled ? canvasAssistantGenerationRows(history, nodes, handledProposals, local ? canvasId : undefined) : [],
        [enabled, local, history, nodes, handledProposals, canvasId]);
    const turnIds = useMemo(() => [...new Set(rows.filter(row => row.submitted).map(row => row.turnId))], [rows]);
    const results = useQueries({
        queries: turnIds.map(id => assistantProductionStatusQuery(canvasId, id)),
        combine: queries => queries.map(query => ({ data: query.data, error: query.isError })),
    });
    const cards = useMemo(() => {
        const receipts = new Map(turnIds.map((id, index) => [id, results[index]]));
        return rows.flatMap<OrderCard>(row => {
            const response = receipts.get(row.turnId);
            const receipt = response?.data?.proposals.find(item => item.proposalId === row.proposal.proposalId);
            const stage = canvasGenerationStage(row, runningProposalIds.has(row.proposal.proposalId), receipt?.targets);
            if (stage === "hidden") return [];
            const target = receipt?.targets.find(item => item.nodeId === row.node.id && item.kind === row.proposal.kind);
            const unavailable = row.submitted && (stage === "generating" || stage === "checking") &&
                (response?.error || Boolean(response?.data && !receipt));
            return [{ ...row, stage, target, unavailable }];
        });
    }, [rows, runningProposalIds, results, turnIds]);

    const { sessionId, pendingAgentMode, activeTurnId, goalTeam, pendingSelectedNodeIds, pendingAttachments } = assistant;
    const value = useMemo(() => enabled ? {
        state: local ? projectCanvasCrew({
            assistant: { sessionId, canvasId, pendingAgentMode, activeTurnId, streaming, awaitingReceipt, activity,
                goalTeam, pendingSelectedNodeIds, pendingAttachments },
            turns: history, nodes: nodeById, projects, presence, drafts, editable, orders: cards,
        }) : undefined,
        drafts, cards,
    } : null, [enabled, local, sessionId, canvasId, pendingAgentMode, activeTurnId, streaming, awaitingReceipt, activity, goalTeam,
        pendingSelectedNodeIds, pendingAttachments, history, nodeById, projects, presence, drafts, editable, cards]);
    const ready = enabled && assistant.historyLoaded && !assistant.historyError && !assistant.sessionBusy &&
        !streaming && !awaitingReceipt;
    return <CanvasCrewContext.Provider value={value}>
        {ready && latest && dispatch && nativeGeneration && blocked?.dispatch !== dispatch &&
            <AssistantNativeSubmission canvasId={canvasId} generation={nativeGeneration}
                drafts={drafts.get(latest.turnId) || []} onBlocked={reason => setBlocked({ dispatch, reason })}/>}
        {children}
    </CanvasCrewContext.Provider>;
}
