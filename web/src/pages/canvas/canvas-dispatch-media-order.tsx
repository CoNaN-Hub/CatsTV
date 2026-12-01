import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "antd";
import {
    approveGenerationOrder, assistantGoalProjectKey, assistantGoalProjectsKey, listGenerationOrders,
    type AssistantGoalProject, type AssistantGoalTask,
} from "@/services/api/agent-assistant";

const units = { image: "张图片", video: "段视频", audio: "条音频" };

export function CanvasDispatchMediaOrder({ project, task, readOnly }: { project: AssistantGoalProject; task: AssistantGoalTask; readOnly: boolean }) {
    const client = useQueryClient();
    const canvasOrdersKey = ["assistant-goal-media-orders", project.canvasId];
    const key = [...canvasOrdersKey, task.mediaProposalId];
    const orders = useQuery({ queryKey: key, queryFn: () => listGenerationOrders(project.canvasId) });
    const order = orders.data?.orders.find(item => item.proposalId === task.mediaProposalId && item.goalMedia?.goalId === project.id &&
        item.goalMedia?.taskId === task.id && item.goalMedia?.revision === task.revision);
    const approve = useMutation({
        mutationFn: (proposalId: string) => approveGenerationOrder(proposalId),
        onSuccess: async response => {
            if (response.order) client.setQueryData(key, (current?: Awaited<ReturnType<typeof listGenerationOrders>>) => current && {
                orders: current.orders.map(item => item.proposalId === response.order!.proposalId ? response.order! : item),
            });
            await Promise.all([
                client.invalidateQueries({ queryKey: assistantGoalProjectKey(project.id) }),
                client.invalidateQueries({ queryKey: assistantGoalProjectsKey(project.canvasId) }),
                client.invalidateQueries({ queryKey: canvasOrdersKey }),
            ]);
        },
    });

    if (orders.isError) return <p role="status">生成单暂时无法读取。<Button size="small" onClick={() => void orders.refetch()}>重新读取</Button></p>;
    if (orders.isPending) return <p role="status">正在读取生成单…</p>;
    if (!order) return <p role="status">未找到本稿的生成单。</p>;
    if (order.status === "submitted") return null;
    const quantity = `${order.goalMediaQuantity} ${units[order.kind]}`;
    return <section className="canvas-assistant-card" aria-label="确认目标工程生成">
        <p>{quantity} · {order.model}</p>
        {order.goalMediaQuote?.text ? <p>{order.goalMediaQuote.text}</p> : null}
        {order.targetViews?.[0]?.prompt ? <details><summary>{order.kind === "audio" && task.mediaOperation !== "generate" ? "朗读内容" : "生成提示词"}</summary><p>{order.targetViews[0].prompt}</p></details> : null}
        {order.goalMediaCanApprove && !readOnly ? <Button size="small" type="primary" loading={approve.isPending}
            disabled={approve.isSuccess || order.status !== "pending"} onClick={() => approve.mutate(order.proposalId)}>确认生成 {quantity}</Button> : null}
        {!order.goalMediaCanApprove ? <p role="status">当前渠道没有可确认的费用估算。请选择有明确报价的模型后重新开单。</p> : null}
        {approve.error ? <p role="alert">{approve.error.message}</p> : null}
    </section>;
}
