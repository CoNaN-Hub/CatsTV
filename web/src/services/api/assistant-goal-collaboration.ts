import { ensureAgentUiSession, resetAgentUiSession } from "./agent-assistant";
import { ApiError, apiBaseURL } from "./request";
import { consumeTaskTextStream, createTaskTextStreamParser } from "./task-text-stream";

type CollaborationTask = {
    projectId: string;
    taskId: string;
    revision?: number;
    targetNodeId?: string;
};

export type AssistantGoalCollaborationEvent = CollaborationTask & (
    | {
        type: "goal.node_placeholder";
        agentId: string;
        role: string;
        title: string;
        dependsOn: string[];
    }
    | {
        type: "task.presence";
        agentIconKey: string;
        phase: "reading" | "writing" | "layout" | "polishing" | "done";
        bubbleText: string;
    }
);

/**
 * Observe one authenticated SSE connection. Each callback replaces the full
 * projection, including an empty array when the canvas has no active work.
 * A done event may remain in multiple snapshots. Use projectId, taskId and
 * revision to play its completion once per task revision.
 */
export async function watchAssistantGoalCollaboration(
    canvasId: string,
    onSnapshot: (events: AssistantGoalCollaborationEvent[]) => void,
    signal: AbortSignal,
): Promise<void> {
    try {
        signal.throwIfAborted();
        const token = await ensureAgentUiSession();
        signal.throwIfAborted();
        const base = apiBaseURL.replace(/\/+$/, "");
        const response = await fetch(`${base}/assistant/canvases/${encodeURIComponent(canvasId)}/goal-collaboration`, {
            headers: { Accept: "text/event-stream", "X-Beeftv-Ui-Session": token },
            credentials: "include",
            signal,
        });
        if (!response.ok) {
            const failure = await response.json().catch(() => undefined);
            if (response.status === 403 && failure?.reason === "unauthenticated") resetAgentUiSession(token);
            throw new ApiError("画布协作事件暂时不可用", { status: response.status, reason: failure?.reason });
        }
        if (!response.body || !response.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream")) {
            await response.body?.cancel().catch(() => undefined);
            throw new Error("画布协作接口未返回事件流");
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        const parser = createTaskTextStreamParser();
        try {
            while (!signal.aborted) {
                const { done, value } = await reader.read();
                if (done) break;
                consumeTaskTextStream(parser, decoder.decode(value, { stream: true }), event => {
                    if (signal.aborted) return;
                    if (event.event === "error") throw new Error("画布协作事件暂时不可用");
                    if (event.event !== "snapshot") return;
                    if (!Array.isArray(event.data)) throw new Error("画布协作事件格式无效");
                    onSnapshot(event.data as AssistantGoalCollaborationEvent[]);
                });
            }
        } finally {
            await reader.cancel().catch(() => undefined);
            reader.releaseLock();
        }
    } catch (error) {
        if (!signal.aborted) throw error;
    }
}
