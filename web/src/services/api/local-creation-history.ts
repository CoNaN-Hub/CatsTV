import { isLocalMediaCLI } from "@/lib/creation-channels";
import { ensureAgentUiSession } from "./agent-assistant";
import { withAgentUiReadSession } from "./agent-ui-session";
import type { LocalCreationJob, LocalCreationKind, LocalCreationProvider } from "./local-creation";
import { compactApiParams, http } from "./request";
import type { CanvasCreationSettings } from "@/types/canvas";

export type LocalCreationHistoryItem = {
    runId: string;
    provider: LocalCreationProvider;
    kind: Exclude<LocalCreationKind, "text">;
    prompt: string;
    resourceId: string;
    createdAt: string;
    modelLabel?: string;
    settings?: CanvasCreationSettings;
};

type HistoryPage = { canvasId: string; items: LocalCreationHistoryItem[]; hasMore: boolean };

type Activity = Pick<LocalCreationJob, "kind" | "state" | "provider" | "nextQueryAt"> & { queryDelayed?: boolean };

export function getLocalCreationActivity(canvasId: string, id: string, signal: AbortSignal) {
    return withAgentUiReadSession(token =>
        http.get<Activity>(`/assistant/local-creation/jobs/${encodeURIComponent(id)}`, {
            headers: { "X-Catstv-Ui-Session": token },
            params: compactApiParams({ canvasId, view: "activity" }),
            timeout: 15_000, signal,
        }), signal);
}

export async function syncHomeCreation(canvasId: string, run: Pick<LocalCreationJob, "kind" | "id" | "provider">, signal: AbortSignal) {
    const check = (job: Activity) => {
        if (job.kind !== run.kind || job.provider !== run.provider) throw new Error("任务与画布不匹配");
        return job.state === "pending" && job.queryDelayed && (job.nextQueryAt ?? 0) > Date.now()
            ? "unavailable" as const : job.state;
    };
    const current = await getLocalCreationActivity(canvasId, run.id, signal);
    const state = check(current);
    if (state !== "pending" || signal.aborted || !isLocalMediaCLI(run.provider) ||
        (current.nextQueryAt ?? 0) > Date.now()) return state;
    const job = await http.post<Activity>(`/assistant/local-creation/jobs/${encodeURIComponent(run.id)}/retrieve`, {}, {
        headers: { "X-Catstv-Ui-Session": await ensureAgentUiSession() },
        params: compactApiParams({ canvasId, view: "activity" }),
        timeout: 15_000, signal,
    });
    return check(job);
}

export async function listLocalCreationHistory(canvasId: string, page: number, signal: AbortSignal) {
    const result = await withAgentUiReadSession(token => http.get<HistoryPage>("/assistant/local-creation/history", {
        headers: { "X-Catstv-Ui-Session": token },
        params: compactApiParams({ canvasId, page, pageSize: 60 }),
        timeout: 15_000, signal,
    }), signal);
    if (result.canvasId !== canvasId || !Array.isArray(result.items)) throw new Error("无法确认本机生成记录所属画布");
    return result;
}
