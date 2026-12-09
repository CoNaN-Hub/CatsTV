import { useEffect, useMemo, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
    assistantGoalProjectKey, assistantGoalProjectsKey, isAssistantGoalProjectActive,
    listAssistantGoalProjects, readAssistantGoalProject, type AssistantGoalProject,
} from "@/services/api/agent-assistant";
import type { CanvasAssistantController } from "./use-canvas-assistant";

const NO_PROJECTS: AssistantGoalProject[] = [];

export function useCanvasGoalProjects(
    canvasId: string | null | undefined,
    enabled: boolean,
    assistant: Pick<CanvasAssistantController, "turns" | "sessionId" | "observingHistory" | "historyLoaded" |
        "streaming" | "awaitingReceipt" | "sessionBusy" | "supplementBusy" | "refreshGoalHistory">,
    onDelivery: (nodeIds: string[]) => void,
    detailGoalId?: string,
) {
    const seen = useRef({ canvasId, nodes: new Set<string>(), groupedPlans: new Set<string>() });
    const onDeliveryRef = useRef(onDelivery);
    onDeliveryRef.current = onDelivery;
    const client = useQueryClient();
    const { turns, sessionId, refreshGoalHistory } = assistant;
    const latestGoalTurn = turns.findLast(turn => (turn.goalProjectId || turn.goalAdjustmentId) && !turn.goalSummaryId)?.turnId;
    const list = useQuery({
        queryKey: assistantGoalProjectsKey(canvasId),
        enabled: Boolean(canvasId && enabled),
        queryFn: ({ signal }) => listAssistantGoalProjects(canvasId!, signal),
        refetchInterval: ({ state }) => state.data?.some(isAssistantGoalProjectActive) ? 1800 : false,
    });
    const projects = list.data ?? NO_PROJECTS;
    const listed = projects.find(goal => goal.id === detailGoalId);
    const detail = useQuery({
        queryKey: assistantGoalProjectKey(detailGoalId),
        enabled: Boolean(canvasId && enabled && detailGoalId && !listed),
        queryFn: ({ signal }) => readAssistantGoalProject(detailGoalId!, signal),
        refetchInterval: ({ state }) => state.data?.canvasId === canvasId && state.data && isAssistantGoalProjectActive(state.data) ? 1800 : false,
    });
    const historical = detail.data?.canvasId === canvasId && !listed ? detail.data : undefined;
    const observed = useMemo(() => historical ? [...projects, historical] : projects, [historical, projects]);

    useEffect(() => {
        if (!canvasId || !enabled || !latestGoalTurn) return;
        void client.invalidateQueries({ queryKey: assistantGoalProjectsKey(canvasId) });
        if (detailGoalId) void client.invalidateQueries({ queryKey: assistantGoalProjectKey(detailGoalId) });
    }, [canvasId, client, detailGoalId, enabled, latestGoalTurn]);
    useEffect(() => {
        if (seen.current.canvasId !== canvasId) seen.current = { canvasId, nodes: new Set(), groupedPlans: new Set() };
        if (!enabled) return;
        const changed = new Set<string>();
        let groupingSettled = false;
        for (const goal of observed) {
            if (goal.status !== "running" && goal.tasks.some(task => task.groupTitle)) {
                const plan = `${goal.id}:${goal.planVersion}`;
                if (!seen.current.groupedPlans.has(plan)) {
                    seen.current.groupedPlans.add(plan);
                    groupingSettled = true;
                }
            }
            for (const task of goal.tasks) {
                const nodeId = task.output?.nodeId;
                if (task.status !== "completed" || !nodeId) continue;
                const receipt = JSON.stringify([goal.id, task.id, nodeId, task.output?.canvasRevision ?? task.revision]);
                if (seen.current.nodes.has(receipt)) continue;
                seen.current.nodes.add(receipt);
                changed.add(nodeId);
            }
        }
        if (changed.size || groupingSettled) onDeliveryRef.current([...changed]);
    }, [canvasId, enabled, observed]);

    const observingIdleHistory = assistant.observingHistory && assistant.historyLoaded && !assistant.streaming &&
        !assistant.awaitingReceipt && !assistant.sessionBusy && !assistant.supplementBusy;
    useEffect(() => {
        if (!enabled || !canvasId || !sessionId || !observingIdleHistory) return;
        const knownTurns = new Set(turns.map(turn => turn.turnId));
        const missing = observed.flatMap(goal => goal.canvasId === canvasId && goal.sessionId === sessionId &&
            goal.summaryStatus === "completed" && goal.summaryTurnId && !knownTurns.has(goal.summaryTurnId) ? [goal.summaryTurnId] : []);
        if (!missing.length) return;
        let reading = false;
        const refresh = async () => {
            if (reading) return;
            reading = true;
            if (await refreshGoalHistory(canvasId, sessionId, missing)) clearInterval(timer);
            reading = false;
        };
        const timer = setInterval(() => void refresh(), 1800);
        void refresh();
        return () => clearInterval(timer);
    }, [canvasId, enabled, observed, observingIdleHistory, refreshGoalHistory, sessionId, turns]);

    return {
        projects,
        listLoading: list.isLoading,
        listError: list.isError,
        reloadList: list.refetch,
        detailProject: listed ?? historical,
        detailLoading: detail.isLoading,
        detailError: detail.isError,
        reloadDetail: detail.refetch,
    };
}
