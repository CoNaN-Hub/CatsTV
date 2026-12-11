import { ApiError, http } from "./request";

export const ASSISTANT_READ_TIMEOUT_MS = 55_000;
export const ASSISTANT_UI_FORBIDDEN = "当前页面无法使用创作助手，请重新打开画布";
export const ASSISTANT_HOST_NOT_READY = "创作助手还没准备好，请稍后再试";

// UI 会话凭据只保存在内存里：刷新页面即重新签发，不写入 localStorage。
let uiSession: { token: string; expiresAt: number } | null = null;
let uiSessionPending: { promise: Promise<string> } | null = null;
let uiSessionGeneration = 0;

export async function ensureAgentUiSession(): Promise<string> {
    if (uiSession && Date.now() + 30_000 < uiSession.expiresAt) return uiSession.token;
    if (uiSessionPending) return uiSessionPending.promise;
    const generation = ++uiSessionGeneration;
    const promise = issueAgentUiSession(generation);
    uiSessionPending = { promise };
    try {
        return await promise;
    } finally {
        if (uiSessionPending?.promise === promise) uiSessionPending = null;
    }
}

async function issueAgentUiSession(generation: number): Promise<string> {
    let data: { token?: string; expiresAt?: string };
    try {
        data = await http.post<{ token: string; expiresAt: string }>("/assistant/ui-session", {}, { timeout: ASSISTANT_READ_TIMEOUT_MS });
    } catch (error) {
        if (error instanceof ApiError) {
            if (error.status === 403) {
                throw new Error(ASSISTANT_UI_FORBIDDEN);
            }
            if (error.reason === "host_unreachable" || error.status === 503) {
                throw new ApiError(
                    ASSISTANT_HOST_NOT_READY,
                    {
                        code: error.code,
                        status: error.status,
                        reason: error.reason || "host_unreachable",
                        cause: error,
                    },
                );
            }
        }
        throw new Error("创作助手暂时不可用，请稍后再试");
    }
    if (!data?.token) throw new Error("创作助手暂时不可用，请稍后再试");
    if (generation !== uiSessionGeneration) throw new Error("当前页面会话已更新，请重新发送");
    // Invalid/missing expiry is never cached; the server remains the authority on validity.
    const expiresAt = Date.parse(data.expiresAt ?? "");
    uiSession = Number.isFinite(expiresAt) ? { token: data.token, expiresAt } : null;
    return data.token;
}

export function resetAgentUiSession(rejectedToken?: string) {
    if (rejectedToken !== undefined) {
        if (uiSession?.token === rejectedToken) uiSession = null;
        return;
    }
    uiSession = null;
    uiSessionPending = null;
    uiSessionGeneration += 1;
}

/** Retry a read once when a restarted local backend no longer knows the cached session. */
export async function withAgentUiReadSession<T>(read: (token: string) => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    const token = await ensureAgentUiSession();
    signal?.throwIfAborted();
    try {
        return await read(token);
    } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 403 || error.reason !== "unauthenticated") throw error;
        signal?.throwIfAborted();
        resetAgentUiSession(token);
        const refreshed = await ensureAgentUiSession();
        signal?.throwIfAborted();
        return read(refreshed);
    }
}
