import { Button } from "antd";
import { useEffect, useState } from "react";
import { getAgentHostStatus } from "@/services/api/agent-assistant";
import type { AssistantActivity } from "./canvas-assistant-activity";

// Only meaningful updates reset the clock. Health probes never replay the prompt.
export function AssistantWaitNotice({ activity }: { activity: AssistantActivity }) {
    const [now, setNow] = useState(Date.now);
    const [ackAt, acknowledge] = useState(0);
    const [health, setHealth] = useState("");
    const last = activity.lastProgressAt ?? activity.startedAt + (activity.steps.at(-1)?.elapsedMs ?? 0);
    const quiet = now - last;
    const probe = quiet >= 15 * 60_000;
    useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), 5000);
        return () => window.clearInterval(timer);
    }, []);
    useEffect(() => {
        setHealth("");
        if (!probe) return;
        const controller = new AbortController();
        const check = async () => {
            try {
                const host = await getAgentHostStatus({ signal: controller.signal });
                if (!controller.signal.aborted) setHealth(host.available ? "助手服务可连接" : "助手服务暂不可用");
            } catch {
                if (!controller.signal.aborted) setHealth("暂时无法确认助手连接");
            }
        };
        void check();
        const timer = window.setInterval(check, 60_000);
        return () => { window.clearInterval(timer); controller.abort(); };
    }, [probe]);
    if (now - Math.max(last, ackAt) < 5 * 60_000) return null;
    return <div role="status">
        已有 {Math.floor(quiet / 60_000)} 分钟未收到新进展。{health && health + "。"}仍在等待，可随时停止。
        <Button type="link" size="small" onClick={() => acknowledge(Date.now())}>继续等待</Button>
    </div>;
}
