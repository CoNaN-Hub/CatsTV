import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { assistantGoalProjectsKey, listAssistantGoalProjects } from "@/services/api/agent-assistant";

export function useCanvasGoalProjects(
    canvasId: string | null | undefined,
    enabled: boolean,
    latestGoalTurn: string | undefined,
    onDelivery: (nodeIds: string[]) => void,
) {
    const seen = useRef<{ canvasId: string | null | undefined; nodes: Set<string> }>({ canvasId, nodes: new Set() });
    const onDeliveryRef = useRef(onDelivery);
    onDeliveryRef.current = onDelivery;
    const client = useQueryClient();
    const query = useQuery({
        queryKey: assistantGoalProjectsKey(canvasId),
        enabled: Boolean(canvasId && enabled),
        queryFn: ({ signal }) => listAssistantGoalProjects(canvasId!, signal),
        refetchInterval: ({ state }) => state.data?.some(project => project.status === "running") ? 1800 : false,
    });
    useEffect(() => {
        if (canvasId && latestGoalTurn) void client.invalidateQueries({ queryKey: assistantGoalProjectsKey(canvasId) });
    }, [canvasId, client, latestGoalTurn]);
    useEffect(() => {
        if (seen.current.canvasId !== canvasId) seen.current = { canvasId, nodes: new Set() };
        const changed = new Set<string>();
        for (const goal of query.data ?? []) {
            for (const task of goal.tasks) {
                const nodeId = task.output?.nodeId;
                if (task.status !== "completed" || !nodeId) continue;
                const receipt = JSON.stringify([goal.id, task.id, task.output?.canvasRevision]);
                if (seen.current.nodes.has(receipt)) continue;
                seen.current.nodes.add(receipt);
                changed.add(nodeId);
            }
        }
        if (changed.size) onDeliveryRef.current([...changed]);
    }, [canvasId, query.data]);
    return query.data ?? [];
}
