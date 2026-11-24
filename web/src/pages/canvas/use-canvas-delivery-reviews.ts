import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { getActiveUserScope } from "@/lib/user-scope";
import { getAssistantHistory, listAssistantSessions } from "@/services/api/agent-assistant";
import type { AssistantHistory } from "@/services/api/agent-assistant-turn";
import type { CanvasNodeData } from "@/types/canvas";
import { canvasDeliveryReviews, withDeliveryUndoState } from "./canvas-delivery-reviews";
import { canvasGoalProgress } from "./canvas-goal-progress";
import type { CanvasAssistantController } from "./use-canvas-assistant";

type VisitedHistories = Map<string, AssistantHistory["turns"]>;

export function useCanvasDeliveryReviews(canvasId: string, assistant: CanvasAssistantController, nodes: CanvasNodeData[], enabled: boolean) {
    const scope = getActiveUserScope();
    const queryClient = useQueryClient();
    const visitedKey = useMemo(() => ["canvas-delivery-session-history", scope, canvasId], [canvasId, scope]);
    const { data: visited } = useQuery<VisitedHistories>({ queryKey: visitedKey, queryFn: skipToken });
    const archived = useQuery({
        queryKey: ["canvas-delivery-reviews", scope, canvasId],
        enabled,
        retry: 1,
        staleTime: 60_000,
        refetchOnMount: "always",
        queryFn: async ({ signal }) => {
            const { sessions, currentSessionId } = await listAssistantSessions(canvasId);
            const history: AssistantHistory[] = [];
            const completed = sessions.filter(session => session.turnCount > 0 || session.sessionId === currentSessionId);
            for (let start = 0; start < completed.length && !signal.aborted; start += 4) {
                const batch = await Promise.allSettled(completed.slice(start, start + 4).map(session => getAssistantHistory(canvasId, session.sessionId)));
                for (const result of batch) if (result.status === "fulfilled") history.push(result.value);
            }
            return { history, currentSessionId };
        },
    });

    const liveTurns = useMemo(() => withDeliveryUndoState(assistant.turns, assistant.turnStatus), [assistant.turnStatus, assistant.turns]);
    useEffect(() => {
        const id = assistant.sessionId;
        if (!enabled || !id || !assistant.historyLoaded) return;
        queryClient.setQueryData<VisitedHistories>(visitedKey, previous => {
            const available = new Set(assistant.sessions.map(item => item.sessionId));
            const sessions = new Map([...(previous ?? [])].filter(([session]) => available.has(session)));
            sessions.set(id, liveTurns);
            return sessions;
        });
    }, [assistant.historyLoaded, assistant.sessionId, assistant.sessions, enabled, liveTurns, queryClient, visitedKey]);

    const ordered = useMemo(() => {
        const histories = new Map((archived.data?.history ?? []).map(history => [history.sessionId, history.turns]));
        // Retain observed receipts when the composer switches to a different session.
        for (const [id, items] of visited ?? []) histories.set(id, items);
        if (assistant.sessionId) histories.set(assistant.sessionId, liveTurns);
        const turns = new Map<string, { sessionId: string; turn: AssistantHistory["turns"][number] }>();
        const sessionIds = assistant.historyLoaded ? new Set(assistant.sessions.map(item => item.sessionId)) : null;
        for (const [id, items] of histories) {
            if (sessionIds && id !== assistant.sessionId && !sessionIds.has(id)) continue;
            for (const turn of items) turns.set(turn.turnId, { sessionId: id, turn });
        }
        return [...turns.values()].sort((left, right) => (left.turn.createdAt ?? "").localeCompare(right.turn.createdAt ?? ""));
    }, [archived.data, assistant.historyLoaded, assistant.sessionId, assistant.sessions, liveTurns, visited]);
    const reviews = useMemo(() => canvasDeliveryReviews(ordered.map(({ turn }) => turn), canvasId), [canvasId, ordered]);
    const recovered = !assistant.historyLoaded ? archived.data?.history.find(history => history.sessionId === archived.data?.currentSessionId) : undefined;
    const liveSessionId = assistant.sessionId ?? recovered?.sessionId;
    const liveTeam = assistant.streaming || assistant.awaitingReceipt ? assistant.goalTeam : recovered?.active?.goalTeam;
    const liveRevision = recovered?.active?.goalRevision;
    const progress = useMemo(() => canvasGoalProgress(ordered, nodes, canvasId,
        liveSessionId && liveTeam ? { sessionId: liveSessionId, team: liveTeam, revision: liveRevision } : undefined),
    [canvasId, liveRevision, liveSessionId, liveTeam, nodes, ordered]);
    return { reviews, progress };
}
