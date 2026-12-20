import { ensureAgentUiSession } from "./agent-assistant";
import { withAgentUiReadSession } from "./agent-ui-session";
import { ApiError, getTransportFailureKind, http } from "./request";
import type { CanvasCreationSettings } from "@/types/canvas";

export type BrowserCreationProvider = "google-flow" | "gemini-web";
export type LocalCreationProvider = "antigravity" | "codex" | "dreamina" | "pippit" | "lovart" | "libtv" | BrowserCreationProvider;
export type LocalCreationStatusProvider = LocalCreationProvider;
export type LocalCreationKind = "text" | "image" | "video" | "audio";

export type LocalCreationOptions = CanvasCreationSettings & {
    prompt: string;
    kind: LocalCreationKind;
    imageEdit?: "layers" | "motion";
    existingVideo?: boolean;
    existingMedia?: boolean;
    originalJobId?: string;
};

export type LocalCreationJob = {
    id: string;
    provider: LocalCreationProvider;
    kind: LocalCreationKind;
    state: "running" | "pending" | "awaiting_confirmation" | "completed" | "failed" | "interrupted";
    localQueue?: boolean;
    prompt?: string;
    settings?: CanvasCreationSettings & Pick<LocalCreationOptions, "imageEdit">;
    text?: string;
    layerIds?: string[];
    angleIds?: string[];
    resourceId?: string;
    providerJobId?: string;
    nextQueryAt?: number;
    canRetryMedia?: boolean;
    confirmationCredits?: number;
    detail?: string;
};

export type LocalCreationStatus = {
    browserOffline?: boolean;
    browserUpgradeRequired?: boolean;
    extensionVersion?: string;
    projectSessions?: boolean;
    usesOfficialPluginClient?: boolean;
    available: boolean;
    connected: boolean;
    flowRecovery?: boolean;
    mediaRecovery?: boolean;
    audioConnected?: boolean;
    automaticTabs?: boolean;
    audioRecovery?: boolean;
    geminiImageEdit?: boolean;
    flowImageEdit?: boolean;
    geminiVideoRecovery?: boolean;
    flowSettings?: boolean;
    detail: string;
    models?: string[];
    imageModels?: string[];
    imagePromptRatioModels?: string[];
    imageEditModels?: string[];
    toolReferences?: { kind: string; model: string; maxImages: number; priority: number; ratios?: string[]; inspect?: boolean; layers?: boolean; previewOnly?: boolean }[];
    referenceImageModels?: string[];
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
    return readLocalCreation<LocalCreationStatus>(`/providers/${provider}`, signal, provider === "pippit" ? 45_000 : ["antigravity", "lovart", "libtv", "dreamina"].includes(provider) ? 25_000 : 15_000);
}

export function getLocalImageTools(signal?: AbortSignal) {
    return readLocalCreation<{ engines: string[] }>("/image-tools", signal);
}

export type ToolPackID = "cutout" | "layers" | "upscale" | "whisper" | "draft";
export type ToolPackStatus = {
    id: ToolPackID;
    state: "ready" | "missing" | "installing" | "busy" | "failed" | "unsupported";
    stage?: string;
    received: number;
    total: number;
    detail?: string;
};

export function getToolPack(id: ToolPackID, signal?: AbortSignal) {
    return readLocalCreation<ToolPackStatus>("/tool-packs/" + id, signal);
}

export async function setToolPackInstallation(id: ToolPackID, action: "install" | "cancel") {
    return http.post<ToolPackStatus>(root + "/tool-packs/" + id + (action === "cancel" ? "/cancel" : ""), {}, await config());
}

export function getLocalTranscriptionTools(signal?: AbortSignal) {
    return readLocalCreation<{ configured: string[] }>("/transcription-tools", signal);
}

export async function localLoopGif(video: Blob, signal: AbortSignal) {
    const form = new FormData();
    form.set("video", video, "clip.mp4");
    return encodeLoop("/video-loop", form, signal);
}

export async function localImageLoopGif(source: Blob, pose: Blob, signal: AbortSignal) {
    const form = new FormData();
    form.set("source", source, "source");
    form.set("pose", pose, "pose");
    return encodeLoop("/image-loop", form, signal);
}

async function encodeLoop(path: "/image-loop" | "/video-loop", form: FormData, signal: AbortSignal) {
    const result = await http.post<{ gif: string }>(root + path, form, { ...(await config()), timeout: 125_000, signal });
    signal.throwIfAborted();
    const decoded = atob(result.gif);
    const data = new Uint8Array(decoded.length);
    for (let i = 0; i < decoded.length; i++) data[i] = decoded.charCodeAt(i);
    return new Blob([data], { type: "image/gif" });
}

export async function runLocalImageTool(image: Blob, options: { action: string; engine?: string }, signal: AbortSignal) {
    const form = new FormData();
    form.set("image", image, "source");
    form.set("options", JSON.stringify(options));
    const result = await http.post<{ images?: string[]; points?: [number, number][] }>(
        root + "/image-tools", form, { ...(await config()), timeout: 325_000, signal });
    signal.throwIfAborted();
    const images = (result.images ?? []).map(encoded => {
        const decoded = atob(encoded);
        const bytes = new Uint8Array(decoded.length);
        for (let index = 0; index < decoded.length; index++) bytes[index] = decoded.charCodeAt(index);
        return new Blob([bytes], { type: "image/png" });
    });
    if (!images.length && options.action !== "suggest") throw Error("本机模型没有输出图片。");
    return { images, points: result.points ?? [] };
}

export type ModelField = {
    key: string;
    label: string;
    values: string[];
    labels?: Record<string, string>;
    default?: string;
    range?: { min: number; max: number; step?: number };
    hiddenWhen?: Record<string, string[]>;
};
export type NativeModelOptions = {
    maxImages?: number;
    loopFrames?: boolean;
    loopRatios?: string[];
    ratios?: string[];
    resolutions?: string[];
    durations?: number[];
    defaults?: Pick<CanvasCreationSettings, "ratio" | "resolution" | "durationSeconds"> & { durationAuto?: boolean };
    extra?: ModelField[];
    limits?: Record<string, Record<string, Record<string, string[]>>>;
    voiceInput?: boolean;
};

export function getModelOptions(provider: "lovart" | "libtv" | "dreamina" | "pippit", kind: "image" | "image-edit" | "video" | "audio", model: string, signal: AbortSignal) {
    return readLocalCreation<NativeModelOptions>(
        `/providers/${provider}/video-options?model=${encodeURIComponent(model)}&kind=${kind}`, signal, provider === "pippit" ? 45_000 : 23_000);
}

export function refreshPippitStatus(signal: AbortSignal) {
    return readLocalCreation<LocalCreationStatus>("/providers/pippit?refresh=1", signal, 45_000);
}

export type NativeCreditEstimate = {
    credits?: { low: number; high: number };
    detail: string;
    sourceUrl?: string;
    checkedOn?: string;
};

// Use the same allow-list for the URL and the cache key. No prompts, asset IDs,
// custom option values, account data or prior bill can enter this lookup.
export function creditEstimateParams(kind: LocalCreationKind, settings: CanvasCreationSettings, hasReference = false, effort?: string) {
    return new URLSearchParams({
        kind, model: settings.model || "", ratio: settings.ratio || "", resolution: settings.resolution || "",
        durationSeconds: String(settings.durationSeconds ?? 0),
        effort: settings.modelParams?.effort ?? effort ?? "",
        hasReference: String(Boolean(hasReference || settings.firstFrame || settings.referenceResourceId || settings.referenceNodeId)),
        otherOptions: String(Boolean(settings.thinking || settings.voice ||
            Object.keys(settings.modelParams ?? {}).some(key => key !== "effort" && key !== "seed"))),
    }).toString();
}

export function getNativeCreditEstimate(provider: LocalCreationProvider, params: string, signal: AbortSignal) {
    return readLocalCreation<NativeCreditEstimate>(`/providers/${provider}/credit-estimate?${params}`, signal, 4500);
}

export async function beginPippitAuthorization() {
    return http.post<{ connected: boolean }>(`${root}/providers/pippit/authorize`, {}, { ...(await config()), timeout: 320_000 });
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
    // Persisted node requests may have been imported from another canvas.
    const job = await http.post<LocalCreationJob>(`${root}/jobs`, { ...options, canvasId, provider, id }, await config());
    if (job.id !== id || job.provider !== provider || job.kind !== options.kind) throw new Error("渠道回执与本次提交不匹配。");
    return job;
}

export async function getLocalCreation(canvasId: string, id: string, signal?: AbortSignal, waitForChange = false) {
    const wait = waitForChange ? "&wait=change" : "";
    const job = await readLocalCreation<LocalCreationJob>(`/jobs/${encodeURIComponent(id)}?canvasId=${encodeURIComponent(canvasId)}${wait}`, signal);
    if (job.id !== id) throw new Error("返回的记录与原任务不匹配。");
    return job;
}

export function canRecoverLocalCreation(job: LocalCreationJob) {
    return Boolean(((job.state === "failed" || job.state === "interrupted") && (job.providerJobId || job.canRetryMedia)) ||
        (job.state === "awaiting_confirmation" && job.providerJobId));
}

export function canReadLocalReceipt(job: LocalCreationJob) {
    return job.state === "pending" && !!job.providerJobId && job.confirmationCredits === undefined &&
        (job.nextQueryAt ?? 0) <= Date.now();
}

// The local server wakes a running read on completion or after two seconds.
// Re-arm quickly after a real wait; bound the rate for older servers that
// answer immediately. Remote receipt deadlines are independent of that wait.
export function localCreationReadDelay(job: LocalCreationJob, waitStarted?: number) {
    if (job.state === "pending" && job.providerJobId && job.nextQueryAt) {
        // The receipt owner has already checked canReadLocalReceipt. A dialog
        // watching the same pending job must not spin while that lookup runs.
        const delay = job.nextQueryAt - Date.now();
        return delay <= 0 ? 1500 : Math.min(2_147_483_647, Math.max(80, delay));
    }
    if (job.state !== "running") return 2000;
    if (waitStarted === undefined) return 80;
    return Math.max(80, 1500 - Math.max(0, Date.now() - waitStarted));
}

// Lost acknowledgments are reconciled by job ID. Never replay submissions or approvals on a timer.
export function localCreationReadRetry(error: unknown, failures = 1) {
    const transport = getTransportFailureKind(error);
    if (!transport && !(error instanceof ApiError && error.retryable)) return;
    const backoff = Math.min(30_000, 2000 * 2 ** Math.min(4, failures - 1));
    return {
        delay: Math.max(backoff, error instanceof ApiError ? error.retryAfterMs ?? 0 : 0),
        detail: (transport === "timeout" ? "读取进度超时" : "暂时无法读取进度") + "，将自动查询原任务。",
    };
}

export async function getFlowCreationSettings(canvasId: string, id: string, signal?: AbortSignal) {
    return readLocalCreation<CanvasCreationSettings>(`/jobs/${encodeURIComponent(id)}/settings?canvasId=${encodeURIComponent(canvasId)}`, signal);
}

export type LocalCreationCredits = { deducted?: number; returned?: number; reserved?: number };

export function getLocalCreationCredits(canvasId: string, id: string, signal?: AbortSignal) {
    return readLocalCreation<LocalCreationCredits>(`/jobs/${encodeURIComponent(id)}/credits?canvasId=${encodeURIComponent(canvasId)}`, signal);
}

export async function retrieveLocalCreation(canvasId: string, id: string, signal?: AbortSignal) {
    const job = await http.post<LocalCreationJob>(`${root}/jobs/${encodeURIComponent(id)}/retrieve?canvasId=${encodeURIComponent(canvasId)}`, {}, { ...await config(), signal });
    if (job.id !== id) throw new Error("返回的记录与原任务不匹配。");
    return job;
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
    effort?: string;
    ratio?: string;
    resolution?: string;
    durationSeconds?: number;
};

export async function toolCreationJob(tool: string, id: string, canvasId?: string, signal?: AbortSignal,
    input?: ToolCreationInput | { credits: number } | { retrieve: true } | { waitForChange: true }) {
    const action = input && "credits" in input ? "/confirm" : input && "retrieve" in input ? "/retrieve" : "";
    const path = `/tools/${encodeURIComponent(tool)}/jobs/${encodeURIComponent(id)}${action}?canvasId=${encodeURIComponent(canvasId || "")}`;
    if (!input || "waitForChange" in input) return readLocalCreation<LocalCreationJob>(path + (input ? "&wait=change" : ""), signal);
    return http.post<LocalCreationJob>(root + path, input, { ...(await config()), signal });
}
