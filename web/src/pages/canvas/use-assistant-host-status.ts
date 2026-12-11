import { useEffect, useState } from "react";
import { getAgentHostStatus, type AgentHostStatus } from "@/services/api/agent-assistant";

export function useAssistantHostStatus(observing: boolean) {
    const [status, setStatus] = useState<AgentHostStatus | null>(null);
    useEffect(() => {
        if (!observing) return;
        const controller = new AbortController();
        const { signal } = controller;
        let timer: ReturnType<typeof setTimeout>;
        let consecutiveFailures = 0;
        const refresh = async () => {
            let next: AgentHostStatus;
            try {
                next = await getAgentHostStatus({ signal });
            } catch {
                next = { available: false, reason: "backend_unreachable" };
            }
            if (signal.aborted) return;
            setStatus(next);
            const reconnecting = !next.available && (next.reason === "backend_unreachable" ||
                next.reason === "host_unreachable" || next.reason === "host_start_failed");
            consecutiveFailures = reconnecting ? consecutiveFailures + 1 : 0;
            const delay = reconnecting ? Math.min(2000 * 2 ** Math.min(consecutiveFailures - 1, 3), 10_000) :
                next.reason === "host_starting" ? 2000 : 5000;
            timer = setTimeout(() => void refresh(), delay);
        };
        void refresh();
        return () => { controller.abort(); clearTimeout(timer); };
    }, [observing]);
    return [status, setStatus] as const;
}
