import type { CanvasNodeData } from "@/types/canvas";
import { AssistantReasoning } from "@/components/ai/message-reasoning";
import { ASSISTANT_LIVE_TURN_KEY, type CanvasAssistantController } from "./use-canvas-assistant";
import { SentReferences } from "./assistant-reference-strip";
import { assistantSkillLabel, assistantVisibleReply } from "./canvas-assistant-copy";
import { ThinkingStatusTicker, readableAssistantReasoning } from "./canvas-assistant-dialogue";
import { assistantPublicDecision, assistantPublicOpening } from "./canvas-assistant-goal-result";
import { GoalDispatchDetails, goalTaskStatus } from "./canvas-assistant-team";
import { CanvasAssistantReply, CanvasAssistantUserMessage } from "./canvas-assistant-turn";

export function PendingAssistantTurn({ assistant, nodes, onManageTasks, separateDispatch, capturing, slowStreamingHint, superLive }: {
    assistant: CanvasAssistantController;
    nodes?: CanvasNodeData[];
    onManageTasks?: () => void;
    separateDispatch: boolean;
    capturing: boolean;
    slowStreamingHint: boolean;
    superLive: boolean;
}) {
    if (!assistant.pendingUserText && !assistant.pendingAttachments.length) return null;
    const liveReply = superLive ? assistantPublicDecision(assistant.streamed) ||
        (!assistant.goalTeam ? assistantPublicOpening(assistant.streamed) : "") : assistant.streamed;
    return (
        <div className="canvas-assistant-turn" data-goal-discussion-turn={ASSISTANT_LIVE_TURN_KEY}>
            {!(separateDispatch && (assistant.pendingContinuationId || (assistant.pendingGoalRevision && !assistant.pendingGoalRevision.editedNode))) ? <CanvasAssistantUserMessage text={assistant.pendingUserText || ""} continuationId={assistant.pendingContinuationId} nodes={nodes} /> : null}
            <SentReferences attachments={assistant.pendingAttachments} />
            {!superLive && assistant.awaitingReceipt ? <p className="canvas-assistant-meta" role="status">正在读取这次处理的最终结果，已有内容仍然保留。</p> : null}
            {assistant.pendingSkills.map(skill => <span className="canvas-assistant-chip" key={skill.skillId}>{assistantSkillLabel(skill)}</span>)}
            {superLive ?
                <ThinkingStatusTicker reconnecting={assistant.awaitingReceipt} activity={assistant.activity} segments={assistant.reasoning} open={Boolean(assistant.reasoningOpen[ASSISTANT_LIVE_TURN_KEY])}
                    onOpenChange={open => assistant.setReasoningOpen(ASSISTANT_LIVE_TURN_KEY, open)} />
                : <AssistantReasoning segments={readableAssistantReasoning(assistant.reasoning)} open={Boolean(assistant.reasoningOpen[ASSISTANT_LIVE_TURN_KEY])}
                    onOpenChange={open => assistant.setReasoningOpen(ASSISTANT_LIVE_TURN_KEY, open)} />}
            {!separateDispatch ? <GoalDispatchDetails live team={assistant.goalTeam} /> :
                assistant.goalTeam?.tasks.length && onManageTasks ? <button type="button"
                    className="canvas-assistant-meta dispatch-summary" onClick={onManageTasks} disabled={capturing}>
                    已交付 {assistant.goalTeam.tasks.filter(t => t.status === "completed").length}/{assistant.goalTeam.tasks.length}
                    {assistant.goalTeam.tasks.filter(t => ["running", "reviewing", "revising"].includes(t.status))
                        .map(t => <span key={t.id}>{t.title} · {goalTaskStatus(t)}</span>)}
                    <span>查看任务分工 →</span>
                </button> : null}
            {assistantVisibleReply(liveReply) ? <CanvasAssistantReply text={liveReply} /> : null}
            {assistant.supplements.map((item, index) => <div key={index} className="canvas-assistant-supplement">
                <CanvasAssistantUserMessage text={item.text} />
                <SentReferences attachments={item.attachments} />
                <p className="canvas-assistant-meta" role="status">{item.status === "accepted" ? "助手已收到补充要求。" : item.status === "sending" ? "正在发送补充要求…" : "未能确认收到补充要求。请查看最新回复后再决定是否发送。"}</p>
            </div>)}
            {assistant.streaming && !superLive ? (
                <>
                    <div className="canvas-assistant-working" role="status" aria-live="polite">
                        <span className="canvas-assistant-working-dots" aria-hidden="true">
                            <span />
                            <span />
                            <span />
                        </span>
                        <span className="canvas-assistant-working-text">{assistant.lifecycleNotice || "助手正在处理…"}</span>
                    </div>
                    {slowStreamingHint && assistant.pendingAgentMode !== "super" ? <p className="canvas-assistant-meta" role="status">思考耗时较长，若开启了系统代理或 VPN 请检查网络连通性，也可点击下方停止后重试。</p> : null}
                </>
            ) : null}
        </div>
    );
}
