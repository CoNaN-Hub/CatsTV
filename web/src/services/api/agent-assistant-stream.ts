import type { AgentLifecycleEvent, AgentProgress, AgentTurnEnd, StreamHandlers } from "./agent-assistant-turn";
import type { AssistantGenerationProposal, AssistantPlan, AssistantReasoningSegment } from "./agent-assistant";

/**
 * 流式结束但本次回合没有结算事件时的用户可见错误。
 *
 * 宿主对每一次对话都恰好发一条 `turn_end`；收到它才算这一回合真的结束。
 * 把「流断了」当成正常结束会让面板停在一段半截回复上，必须显式失败。
 */
export const AGENT_STREAM_INCOMPLETE_MESSAGE = "创作助手的回复没有完整结束，请再试一次";

/**
 * 逐行解析 NDJSON 回合流。
 *
 * 三处必须显式处理，否则会把截断当成成功：
 * 1. 流结束时先 flush 解码器，再处理没有换行符结尾的最后一行；
 * 2. 任何一行 JSON 损坏都按协议破损处理，不能 continue 吞掉；
 * 3. 必须见到 `turn_end` 才认为本次回合已结算。
 */
export async function readAgentTurnStream(
    body: ReadableStream<Uint8Array>,
    handlers: StreamHandlers,
    normalizeAssistantProposal: (proposal: AssistantGenerationProposal) => AssistantGenerationProposal,
    signal?: AbortSignal,
): Promise<{ settled: boolean; turnEnd: AgentTurnEnd | null; malformedLine: string | null; detached: string | null }> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let settled = false;
    let turnEnd: AgentTurnEnd | null = null;
    let malformedLine: string | null = null;
    let detached: string | null = null;

    const handleLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let payload: Record<string, unknown>;
        try {
            payload = JSON.parse(trimmed) as Record<string, unknown>;
        } catch {
            malformedLine = trimmed.slice(0, 200);
            return;
        }
        if (payload.type === "session" && typeof payload.sessionId === "string" && payload.sessionId) {
            handlers.onSession?.(payload.sessionId, typeof payload.turnId === "string" ? payload.turnId : undefined);
            return;
        }
        if (payload.type === "text_delta" && typeof payload.delta === "string") {
            handlers.onDelta?.(payload.delta);
            return;
        }
        if (payload.type === "text_snapshot" && typeof payload.text === "string") {
            handlers.onText?.(payload.text);
            return;
        }
        if (payload.type === "reasoning_snapshot" && Array.isArray(payload.segments)) {
            handlers.onReasoning?.(payload.segments as AssistantReasoningSegment[]);
            return;
        }
        if (payload.type === "plan") {
            handlers.onPlan?.(payload.plan as AssistantPlan | null);
            return;
        }
        if (payload.type === "lifecycle") {
            handlers.onLifecycle?.(payload as unknown as AgentLifecycleEvent);
            return;
        }
        if (payload.type === "progress") {
            const progress = payload.progress as AgentProgress | undefined;
            if (Number.isSafeInteger(progress?.updatedAt) && Array.isArray(progress?.steps)) handlers.onProgress?.(progress);
            return;
        }
        if (payload.type === "agent_end") {
            return;
        }
        if (payload.type === "observer_error") {
            detached = typeof payload.reason === "string" && payload.reason ? payload.reason : "interrupted";
            return;
        }
        if (payload.type === "turn_end") {
            settled = true;
            const rawTurnEnd = payload as unknown as AgentTurnEnd;
            turnEnd = Array.isArray(rawTurnEnd.proposals)
                ? { ...rawTurnEnd, proposals: rawTurnEnd.proposals.map(normalizeAssistantProposal) }
                : rawTurnEnd;
            handlers.onTurnEnd?.(turnEnd);
        }
    };

    try {
        for (;;) {
            const { value, done } = await reader.read();
            if (done) {
                buffer += decoder.decode();
                if (buffer.trim()) handleLine(buffer);
                buffer = "";
                break;
            }
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() ?? "";
            for (const line of lines) handleLine(line);
        }
    } finally {
        reader.releaseLock();
    }
    if (malformedLine !== null) throw new Error(AGENT_STREAM_INCOMPLETE_MESSAGE);
    if (signal?.aborted && !settled) throw new DOMException("请求已取消", "AbortError");
    return { settled, turnEnd, malformedLine, detached };
}
