import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { canvasAgentTaskKey, collectCanvasAgentWork } from "@/components/canvas/canvas-agent-motion";
import { assistantGoalProjectsKey, type AssistantGoalProject, type AssistantGoalTask } from "@/services/api/agent-assistant";
import { watchAssistantGoalCollaboration, type AssistantGoalCollaborationEvent } from "@/services/api/assistant-goal-collaboration";
import { ApiError } from "@/services/api/request";
import { refreshLocalCanvasProjectIfChanged } from "@/services/local-workspace-repository";
import type { CanvasNodeData } from "@/types/canvas";

const EMPTY_EVENTS: AssistantGoalCollaborationEvent[] = [];

export function useCanvasAgentMotion(
    canvasId: string,
    enabled: boolean,
    goals: readonly AssistantGoalProject[],
    nodes: ReadonlyMap<string, CanvasNodeData>,
) {
    const queryClient = useQueryClient();
    const [snapshot, setSnapshot] = useState({ canvasId: "", events: EMPTY_EVENTS });
    const nodesRef = useRef(nodes);
    nodesRef.current = nodes;

    useEffect(() => {
        if (!canvasId || !enabled) return;
        const controller = new AbortController();
        const { signal } = controller;
        let timer: ReturnType<typeof setTimeout>;
        let backoff = 750;
        let announcedTasks = new Set<string>();
        let observedTargets = new Set<string>();
        const queryKey = assistantGoalProjectsKey(canvasId);

        const onSnapshot = (events: AssistantGoalCollaborationEvent[]) => {
            if (signal.aborted) return;
            backoff = 750;
            setSnapshot({ canvasId, events });

            // The workspace tree and the existing goal panel share this query.
            const nextTasks = new Set(events.map(event => canvasAgentTaskKey(event.projectId, event.taskId)));
            if (Array.from(nextTasks).some(key => !announcedTasks.has(key))) {
                void queryClient.invalidateQueries({ queryKey });
            }
            announcedTasks = nextTasks;

            const visibleTargets = events.flatMap(event => event.type === "task.presence" && event.targetNodeId
                ? [event.targetNodeId] : []);
            if (visibleTargets.some(id => !observedTargets.has(id) && !nodesRef.current.has(id))) {
                // Read the real delivery immediately when presence names a node the local editor has yet to see.
                void refreshLocalCanvasProjectIfChanged(canvasId);
            }
            observedTargets = new Set(visibleTargets);
        };
        const connect = async () => {
            try {
                await watchAssistantGoalCollaboration(canvasId, onSnapshot, signal);
            } catch (error) {
                if (error instanceof ApiError && error.status === 404) {
                    if (!signal.aborted) setSnapshot({ canvasId, events: EMPTY_EVENTS });
                    return;
                }
            }
            if (signal.aborted) return;
            timer = setTimeout(connect, backoff);
            backoff = Math.min(backoff * 2, 8000);
        };
        void connect();
        return () => {
            controller.abort();
            clearTimeout(timer);
        };
    }, [canvasId, enabled, queryClient]);

    const tasks = useMemo(() => {
        const result = new Map<string, AssistantGoalTask>();
        for (const goal of goals) {
            if (goal.canvasId !== canvasId) continue;
            for (const task of goal.tasks) result.set(canvasAgentTaskKey(goal.id, task.id), task);
        }
        return result;
    }, [canvasId, goals]);
    const events = enabled && snapshot.canvasId === canvasId ? snapshot.events : EMPTY_EVENTS;
    return useMemo(() => collectCanvasAgentWork(events, tasks, nodes), [events, nodes, tasks]);
}
