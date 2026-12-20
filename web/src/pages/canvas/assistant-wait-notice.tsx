import { Button } from "antd";
import { useEffect, useState } from "react";
import { getAgentHostStatus } from "@/services/api/agent-assistant";
import { activityDuration, type AssistantActivity } from "./canvas-assistant-activity";

export const QUIET_MS = 20_000;
export function quietFor(activity: AssistantActivity, now: number) {
    return now - (activity.lastProgressAt ?? activity.startedAt + (activity.steps.at(-1)?.elapsedMs ?? 0));
}

// Only meaningful updates reset the clock. Health probes never replay the prompt.
export function AssistantWaitNotice({ activity, now = Date.now() }: { activity: AssistantActivity; now?: number }) {
    const [ackAt, acknowledge] = useState(0);
    const [health, setHealth] = useState("");
    const quiet = quietFor(activity, now);
    const probe = quiet >= 35_000;
    useEffect(() => {
        setHealth("");
        if (!probe) return;
        const controller = new AbortController();
        let timer: number | undefined;
        const check = async () => {
            try {
                const host = await getAgentHostStatus({ signal: controller.signal });
                if (!controller.signal.aborted) setHealth(host.available ? "助手服务可连接" : "助手服务暂不可用");
            } catch {
                if (!controller.signal.aborted) setHealth("暂时无法确认助手连接");
            }
            if (!controller.signal.aborted) timer = window.setTimeout(check, 60_000);
        };
        void check();
        return () => { window.clearTimeout(timer); controller.abort(); };
    }, [probe]);
    if (quiet < QUIET_MS || (ackAt > now - quiet && now - ackAt < 60_000)) return null;
    return <div className="assistant-progress-quiet" aria-live="off">
        已有 {activityDuration(quiet)}未收到新进展。{health && health + "。"}仍在等待，可随时停止。
        <Button type="link" size="small" onClick={() => acknowledge(Date.now())}>继续等待</Button>
    </div>;
}
