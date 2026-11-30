import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { grantCanvasGoalImages, readCanvasGoalImageGrant, revokeCanvasGoalImages } from "@/services/api/agent-assistant";

export function CanvasGoalImageGrantControl({ canvasId }: { canvasId: string }) {
    const client = useQueryClient();
    const key = ["canvas-goal-image-grant", canvasId];
    const [count, setCount] = useState(2);
    const [minutes, setMinutes] = useState(30);
    const { data } = useQuery({
        queryKey: key,
        queryFn: ({ signal }) => readCanvasGoalImageGrant(canvasId, signal),
        refetchInterval: ({ state }) => state.data?.grant ? 1800 : false,
    });
    const grant = useMutation({
        mutationFn: () => grantCanvasGoalImages(canvasId, count, minutes),
        onSuccess: () => client.invalidateQueries({ queryKey: key }),
    });
    const revoke = useMutation({
        mutationFn: () => revokeCanvasGoalImages(canvasId),
        onSuccess: () => client.invalidateQueries({ queryKey: key }),
    });
    if (!data?.mockModel) return null;
    const busy = grant.isPending || revoke.isPending;
    const active = data.grant && data.grant.remaining > 0;
    return <section className="canvas-dispatch-goal" aria-label="模拟图片额度">
        <h3>模拟图片额度</h3>
        {data.grant ? <p role="status">余 {data.grant.remaining} / {data.grant.limit} 张</p> : null}
        {active ? <button type="button" disabled={busy} className="canvas-assistant-header-action"
            onClick={() => revoke.mutate()}>撤销授权</button> :
            <form onSubmit={event => { event.preventDefault(); grant.mutate(); }}>
                <label>张数 <input type="number" min={1} max={12} value={count} onChange={event => setCount(event.target.valueAsNumber)} required /></label>
                <label>有效分钟 <input type="number" min={1} max={60} value={minutes} onChange={event => setMinutes(event.target.valueAsNumber)} required /></label>
                <button type="submit" disabled={busy} className="canvas-assistant-header-action">授权自动生成</button>
            </form>}
        {grant.isError || revoke.isError ? <p role="status">模拟图片额度更新失败，请重试。</p> : null}
    </section>;
}
