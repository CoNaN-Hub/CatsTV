import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "antd";
import { useRef, useState } from "react";

import { AppModal } from "@/components/ui/product/app-modal";
import { canRegenerateTaskOutcome, isTaskOutcomeReconciling, isTaskOutcomeRunningOrFetching, normalizeTaskOutcome, taskOutcomeCopy } from "@/lib/task-outcome";
import { getAssistantProductionStatus, type AssistantGenerationProposal } from "@/services/api/agent-assistant";
import { ApiError } from "@/services/api/request";

import type { RetryAssistantProductionTarget } from "./use-canvas-assistant-proposal";

function retryFailureText(error: unknown) {
    switch (error instanceof ApiError ? error.reason : undefined) {
        case "production_revoked": return "这项生成的授权已失效。";
        case "production_changed": return "该素材的生成内容或设置已改动，请让助手重新提出方案。";
        case "production_not_retryable": return "这项生成的状态已改变，请查看最新结果。";
        case "agent_token_cannot_approve": return "需要工作区所有者确认重试。";
        default: return "暂未确认重试是否开始，请查看这项生成的最新状态。";
    }
}

export function CanvasAssistantProductionRetry({ canvasId, turnId, proposal, disabled, onRetry }: {
    canvasId: string;
    turnId: string;
    proposal: AssistantGenerationProposal;
    disabled?: boolean;
    onRetry: RetryAssistantProductionTarget;
}) {
    const queryClient = useQueryClient();
    const queryKey = ["assistant-production-status", canvasId, turnId] as const;
    const [selectedTaskId, setSelectedTaskId] = useState<string>();
    const [submitting, setSubmitting] = useState(false);
    const [feedback, setFeedback] = useState("");
    const submittingRef = useRef(false);
    const accepted = useRef(new Set<string>());
    const { data } = useQuery({
        queryKey,
        queryFn: ({ signal }) => getAssistantProductionStatus(canvasId, turnId, signal),
        staleTime: 0,
        refetchInterval: (query) => query.state.data?.proposals?.some(item => item.awaitingAdmission || item.targets.some(target => {
            const outcome = normalizeTaskOutcome(target.outcome);
            return target.taskId && (target.bindingState === "waiting" || !outcome ||
                isTaskOutcomeRunningOrFetching(outcome) || isTaskOutcomeReconciling(outcome));
        })) ? 2_000 : false,
    });

    const targets = data?.proposals?.find(item => item.proposalId === proposal.proposalId)?.targets ?? [];
    const retryableTargets = targets.flatMap(({ nodeId, taskId, outcome: rawOutcome, retryAllowed }) => {
        const outcome = normalizeTaskOutcome(rawOutcome);
        if (!taskId || retryAllowed !== true || accepted.current.has(taskId) || outcome?.phase !== "failed" || !canRegenerateTaskOutcome(outcome)) return [];
        const title = proposal.production?.targets.find(target => target.nodeId === nodeId)?.title?.trim()
            || proposal.targets?.find(target => target.nodeId === nodeId)?.title?.trim()
            || proposal.order?.targetViews?.find(target => target.nodeId === nodeId)?.title?.trim()
            || "此素材";
        return [{ taskId, title, outcome }];
    });
    const selected = retryableTargets.find(target => target.taskId === selectedTaskId);
    const confirmRetry = async () => {
        if (!selected || disabled || submittingRef.current) return;
        submittingRef.current = true;
        setSubmitting(true);
        setFeedback("");
        try {
            await onRetry(turnId, proposal.proposalId, selected.taskId);
            accepted.current.add(selected.taskId);
        } catch (error) {
            setFeedback(retryFailureText(error));
        } finally {
            setSelectedTaskId(undefined);
            submittingRef.current = false;
            setSubmitting(false);
            void queryClient.invalidateQueries({ queryKey });
        }
    };

    return <>
        {retryableTargets.length ? <div className="canvas-assistant-card-actions">
            {retryableTargets.map(target => <Button key={target.taskId} size="small" autoInsertSpace={false}
                disabled={disabled || submitting} onClick={() => setSelectedTaskId(target.taskId)}>
                重试{target.title}
            </Button>)}
        </div> : null}
        {feedback ? <span className="canvas-assistant-meta" role="status">{feedback}</span> : null}
        {selected ? <AppModal open title={`重试「${selected.title}」？`} okText="确认重试" cancelText="取消"
            okButtonProps={{ autoInsertSpace: false, disabled }} confirmLoading={submitting}
            cancelButtonProps={{ autoInsertSpace: false, disabled: submitting }} closable={!submitting} maskClosable={!submitting} keyboard={!submitting}
            onCancel={() => setSelectedTaskId(undefined)} onOk={() => void confirmRetry()}>
            <p>将使用已确认的方案重新生成这项素材。</p>
            {selected.outcome.regenerate === "confirm" ? <p>{taskOutcomeCopy(selected.outcome).confirmContent}</p> : null}
        </AppModal> : null}
    </>;
}
