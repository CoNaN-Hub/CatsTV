import { ensureAgentUiSession } from "./agent-assistant";
import { withAgentUiReadSession } from "./agent-ui-session";
import { http } from "./request";
import type { CanvasCreationSettings } from "@/types/canvas";

export type BrowserCreationProvider = "google-flow" | "gemini-web";
export type LocalCreationProvider = "antigravity" | "codex" | "dreamina" | "lovart" | "libtv" | BrowserCreationProvider;
export type LocalCreationStatusProvider = LocalCreationProvider;
export type LocalCreationKind = "text" | "image" | "video" | "audio";

export type LocalCreationOptions = CanvasCreationSettings & {
    prompt: string;
    kind: LocalCreationKind;
    imageEdit?: "layers" | "motion";
    existingVideo?: boolean;
    existingMedia?: boolean;
};

export type LocalCreationJob = {
    id: string;
    provider: LocalCreationProvider;
    kind: LocalCreationKind;
    state: "running" | "pending" | "awaiting_confirmation" | "completed" | "failed" | "interrupted";
    prompt?: string;
    settings?: CanvasCreationSettings & Pick<LocalCreationOptions, "imageEdit">;
    text?: string;
    layerIds?: string[];
    angleIds?: string[];
    resourceId?: string;
    providerJobId?: string;
    canRetryMedia?: boolean;
    confirmationCredits?: number;
    detail?: string;
};

export type LocalCreationStatus = {
    usesOfficialPluginClient?: boolean;
    available: boolean;
    connected: boolean;
    flowRecovery?: boolean;
    mediaRecovery?: boolean;
    audioConnected?: boolean;
    automaticTabs?: boolean;
    audioRecovery?: boolean;
    geminiImageEdit?: boolean;
    geminiVideoRecovery?: boolean;
    flowSettings?: boolean;
    detail: string;
    models?: string[];
    imageModels?: string[];
    imageEditModels?: string[];
    videoModels?: string[];
    audioModels?: string[];
    audioTools?: Record<string, string[]>;
    modelNames?: Record<string, string>;
    catalogReady?: boolean;
    reasoningEfforts?: Record<string, string[]>;
    defaultReasoningEfforts?: Record<string, string>;
    credits?: number;
    vip?: boolean;
    accountType?: string;
};
export type DreaminaChallenge = { verificationUrl: string; userCode: string; expiresAt: string };

const root = "/assistant/local-creation";
async function config() {
    return { headers: { "X-Catstv-Ui-Session": await ensureAgentUiSession() }, timeout: 15_000 };
}

export async function getLocalCreationStatus(provider: LocalCreationStatusProvider, signal?: AbortSignal) {
    return readLocalCreation<LocalCreationStatus>(`/providers/${provider}`, signal, ["antigravity", "lovart", "libtv", "dreamina"].includes(provider) ? 25_000 : 15_000);
}

export function getModelOptions(provider: "lovart" | "libtv" | "dreamina", kind: "image" | "video", model: string, signal: AbortSignal) {
    return readLocalCreation<{ ratios?: string[]; resolutions?: string[]; durations?: number[]; extra?: {
            key: string; label: string; values: string[]; default?: string;
            hiddenWhen?: Record<string, string[]>; byVersion?: Record<string, string[]>;
        }[] }>(
        `/providers/${provider}/video-options?model=${encodeURIComponent(model)}&kind=${kind}`, signal, 23_000);
}

function readLocalCreation<T>(path: string, signal?: AbortSignal, timeout = 15_000) {
    return withAgentUiReadSession(token => http.get<T>(`${root}${path}`, {
        headers: { "X-Catstv-Ui-Session": token }, timeout, signal,
    }), signal);
}

export async function beginMediaProviderAuthorization(provider: "lovart" | "libtv") {
    return http.post<{ authorizationUrl: string }>(`${root}/providers/${provider}/authorize`, {}, { ...(await config()), timeout: 25_000 });
}

export async function beginBrowserCreationPairing() {
    return http.post<{ code: string }>(`${root}/browser/begin`, {}, await config());
}

export async function checkBrowserCreationTab(channel: BrowserCreationProvider | "flow-music") {
    return http.post(`${root}/browser/check/${channel}`, {}, { ...(await config()), timeout: 55_000 });
}

export async function disconnectBrowserCreation() {
    return http.post(`${root}/browser/disconnect`, {}, await config());
}

export type CodexChallenge = Pick<DreaminaChallenge, "verificationUrl" | "userCode">;

export async function beginCodexAuthorization() {
    return http.post<CodexChallenge>(`${root}/providers/codex/authorize`, {}, { ...(await config()), timeout: 20_000 });
}

export async function checkCodexAuthorization() {
    return http.post<{ status: LocalCreationStatus | null }>(`${root}/providers/codex/check-authorization`, {}, await config());
}

export async function beginDreaminaAuthorization() {
    return http.post<DreaminaChallenge>(`${root}/providers/dreamina/authorize`, {}, await config());
}

export async function checkDreaminaAuthorization() {
    return http.post<LocalCreationStatus>(`${root}/providers/dreamina/check-authorization`, {}, { ...(await config()), timeout: 25_000 });
}

export async function submitLocalCreation(canvasId: string, provider: LocalCreationProvider, id: string, options: LocalCreationOptions) {
    return http.post<LocalCreationJob>(`${root}/jobs`, { canvasId, provider, id, ...options }, await config());
}

export async function getLocalCreation(canvasId: string, id: string, signal?: AbortSignal) {
    return readLocalCreation<LocalCreationJob>(`/jobs/${encodeURIComponent(id)}?canvasId=${encodeURIComponent(canvasId)}`, signal);
}

export async function getFlowCreationSettings(canvasId: string, id: string, signal?: AbortSignal) {
    return readLocalCreation<CanvasCreationSettings>(`/jobs/${encodeURIComponent(id)}/settings?canvasId=${encodeURIComponent(canvasId)}`, signal);
}

export async function retrieveLocalCreation(canvasId: string, id: string) {
    return http.post<LocalCreationJob>(`${root}/jobs/${encodeURIComponent(id)}/retrieve?canvasId=${encodeURIComponent(canvasId)}`, {}, await config());
}

export async function confirmLocalCreation(canvasId: string, id: string, credits: number) {
    return http.post<LocalCreationJob>(`${root}/jobs/${encodeURIComponent(id)}/confirm?canvasId=${encodeURIComponent(canvasId)}`, { credits }, await config());
}

export function getLocalWaitLimit(signal: AbortSignal) {
    return readLocalCreation<{ minutes: number }>("/wait-limit", signal);
}

export async function setLocalWaitLimit(minutes: number) {
    return http.post<{ minutes: number }>(root + "/wait-limit", { minutes }, await config());
}

export async function stopLocalCreation(canvasId: string, id: string) {
    return http.post<LocalCreationJob>(root + "/jobs/" + encodeURIComponent(id) + "/stop?canvasId=" + encodeURIComponent(canvasId), {}, await config());
}

export async function rebuildLocalSkill(provider: "codex" | "antigravity", model: string, prompt: string, images: string[], signal?: AbortSignal) {
    return http.post<{ text: string }>(`${root}/skill-rebuild`, { provider, model, prompt, images }, { ...(await config()), timeout: 0, signal });
}

type ToolCreationInput = {
    provider: LocalCreationProvider;
    kind: Exclude<LocalCreationKind, "audio">;
    model: string;
    prompt: string;
    images: string[];
    layers?: boolean;
    ratio?: string;
    resolution?: string;
    durationSeconds?: number;
};

export async function toolCreationJob(tool: string, id: string, canvasId?: string, signal?: AbortSignal,
    input?: ToolCreationInput | { credits: number } | { retrieve: true }) {
    const action = input && "credits" in input ? "/confirm" : input && "retrieve" in input ? "/retrieve" : "";
    const path = `/tools/${encodeURIComponent(tool)}/jobs/${encodeURIComponent(id)}${action}?canvasId=${encodeURIComponent(canvasId || "")}`;
    if (!input) return readLocalCreation<LocalCreationJob>(path, signal);
    return http.post<LocalCreationJob>(root + path, input, { ...(await config()), signal });
}
