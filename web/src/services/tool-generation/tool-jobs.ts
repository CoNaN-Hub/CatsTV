import { checkedToolModel } from "./tool-reference-options";
import { waitForRetryDelay } from "@/lib/retry-delay";
import { canReadLocalReceipt, localCreationReadDelay, localCreationReadRetry, toolCreationJob, type LocalCreationJob } from "@/services/api/local-creation";
import type { AtelierGenerationOptions, AtelierGenerationRequest, AtelierReference, AtelierTask } from "./bridge";
import { toolChannelModels } from "./tool-channels";

export async function toolTaskId(tool: string, operation: string) {
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(operation));
    return `tool-local:${tool}:${Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("")}`;
}

function jobScope(id: string, options?: AtelierGenerationOptions) {
    const match = /^tool-local:([a-z0-9-]{1,64}):([a-f0-9]{64})$/.exec(id);
    if (!match || (options?.toolId && options.toolId !== match[1])) throw new Error("渠道任务与当前工具不一致");
    return [match[1], match[2], options?.projectId, options?.signal] as const;
}

function assertToolJob(job: LocalCreationJob, id: string, provider: LocalCreationJob["provider"], kind: LocalCreationJob["kind"]) {
    if (job.id !== id || job.provider !== provider || job.kind !== kind) throw new Error("返回的任务与当前工具不一致");
}

function projectJob(id: string, job: LocalCreationJob): AtelierTask {
    if (job.kind === "audio") throw new Error("此工具不支持音频任务");
    const active = job.state === "running" || (job.state === "pending" && job.providerJobId) || job.state === "awaiting_confirmation";
    const status = job.state === "completed" ? "succeeded" : active ? "running" : "failed";
    const now = new Date().toISOString();
    return {
        id, toolId: id.split(":")[1], mode: job.kind, model: job.settings?.model, status,
        label: job.detail || (job.state === "awaiting_confirmation" ? "等待确认积分" :
            status === "succeeded" ? "已完成" : status === "running" ? "生成中" : "请到渠道查看任务"),
        error: status === "failed" ? job.detail : undefined, canRecover: status === "failed" && !!job.canRetryMedia, createdAt: now, updatedAt: now,
    };
}

export async function submitToolTask(request: AtelierGenerationRequest, options: AtelierGenerationOptions | undefined,
    operation: string, prepare: (item: AtelierReference, index: number) => Promise<string>) {
    const id = await toolTaskId(request.toolId, operation);
    const scope = jobScope(id, options);
    const model = toolChannelModels(request.mode).find(item => item.id === request.model);
    if (!model) throw new Error("所选模型已断开或不可用，请检查渠道连接");
    const loop = request.mode === "video" && request.toolId === "motion-gif" && request.images?.length === 1 && model.supportsFirstFrame && request.options?.videoOperation === "image_to_video";
    const { provider, rawModel, maxImages } = request.images?.length && request.mode !== "text"
        ? await checkedToolModel(model, request.mode) : model;
    const settings = request.options;
    const keyPose = request.mode === "image" && model.supportsImageReference && request.images?.length === 1 &&
        !settings?.imageLayers && !settings?.videoOperation && settings?.durationSeconds == null && settings?.generateAudio == null;
    if (!request.prompt?.trim()) throw new Error("请输入生成指令");
    if (request.mask || (settings?.imageLayers && (!model.supportsImageLayers || request.images?.length !== 1)) || request.videos?.length || request.audios?.length || (settings?.videoOperation && !loop) || (request.toolId === "motion-gif" && !loop && !keyPose)) {
        throw new Error("此渠道不支持该任务需要的蒙版、分层或视频参考，请选择兼容模型。");
    }
    if ((settings?.count ?? 1) > 1) throw new Error("此渠道每次只能生成一份结果，请将数量设为 1。");
    if ((request.images?.length ?? 0) > maxImages) throw new Error(maxImages ? `所选渠道最多支持 ${maxImages} 张参考图` : "所选模型不支持参考图，请切换为改图模型。");
    const prompt = [...(request.textHistory || []).map(item => `${item.role}: ${item.content}`), request.prompt].join("\n");
    const images = await Promise.all((request.images || []).map(prepare));
    const ratio = settings?.aspectRatio;
    const resolution = settings?.resolution;
    const sizeSupported = provider !== "gemini-web" && request.mode !== "text";
    options?.signal?.throwIfAborted();
    let job: LocalCreationJob;
    try {
        job = await toolCreationJob(...scope, {
            provider, model: rawModel, kind: request.mode, prompt, images, layers: settings?.imageLayers,
            effort: provider === "pippit" && request.mode === "image" ? settings?.effort : undefined,
            ratio: sizeSupported && ratio && /^(?:\d+(?:\.\d+)?:\d+(?:\.\d+)?|adaptive|auto)$/.test(ratio) ? ratio : undefined,
            resolution: sizeSupported && resolution && /^(\d+(?:\.\d+)?k|\d+p)$/i.test(resolution) ? resolution : undefined,
            durationSeconds: request.mode === "video" ? Number(settings?.durationSeconds) || undefined : undefined,
        });
    } catch (error) {
        if (!localCreationReadRetry(error) || options?.signal?.aborted) throw error;
        options?.report?.("提交回执暂未收到，正在查询原任务…");
        job = await readReceipt(scope, options);
    }
    assertToolJob(job, scope[1], provider, request.mode);
    return projectJob(id, job);
}

// A lost response may hide a successful write. Reconcile by ID using
// only GET. Never repeat a generation, confirmation or provider submission.
async function readReceipt(scope: ReturnType<typeof jobScope>, options?: AtelierGenerationOptions, change = false) {
    for (let attempt = 1; ; attempt++) {
        options?.signal?.throwIfAborted();
        try {
            return await toolCreationJob(...scope, change && attempt === 1 ? { waitForChange: true } : undefined);
        } catch (error) {
            const retry = localCreationReadRetry(error, attempt);
            if (!retry || attempt >= 5 || options?.signal?.aborted) throw error;
            options?.report?.(retry.detail);
            await waitForRetryDelay(retry.delay, options?.signal);
        }
    }
}

export async function readToolTask(id: string, options?: AtelierGenerationOptions, wait = false) {
    const scope = jobScope(id, options);
    let job = await readReceipt(scope, options);
    const { provider, kind } = job;
    let recovered = false;
    const deadline = Date.now() + 35 * 60_000;
    let waitStarted: number | undefined;
    while (true) {
        options?.signal?.throwIfAborted();
        assertToolJob(job, scope[1], provider, kind);
        if (wait && !recovered && job.canRetryMedia && (job.state === "failed" || job.state === "interrupted")) {
            // Only the original job may reopen the browser. Passive status reads never do so.
            recovered = true;
            job = await toolCreationJob(...scope, { retrieve: true });
            continue;
        }
        if (wait && (job.state === "pending" || job.state === "running")) options?.report?.(job.detail || (job.state === "running" ? "渠道正在生成…" : "等待渠道返回结果…"));
        if (wait && Date.now() >= deadline && (job.state === "pending" || job.state === "running")) {
            throw new Error("等待结果超时，请在原渠道查看任务状态。");
        }
        if (job.state === "awaiting_confirmation") {
            if (!wait) break;
            const credits = job.confirmationCredits;
            if (credits == null || !window.confirm(`本次 Lovart 生成将消耗 ${credits} 积分，确认继续？`)) {
                throw new Error("未确认积分消耗，已停止本次操作。");
            }
            job = await toolCreationJob(...scope, { credits });
            waitStarted = undefined;
        } else if (job.state === "pending" && job.providerJobId && job.confirmationCredits === undefined) {
            if (!canReadLocalReceipt(job)) {
                if (!wait) break;
                await waitForRetryDelay(Math.min(localCreationReadDelay(job), deadline - Date.now()), options?.signal);
                continue;
            }
            try {
                job = await toolCreationJob(...scope, { retrieve: true });
            } catch (error) {
                const retry = localCreationReadRetry(error);
                if (!wait || !retry || options?.signal?.aborted) throw error;
                options?.report?.(retry.detail);
                await waitForRetryDelay(retry.delay, options?.signal);
                job = await readReceipt(scope, options);
            }
            assertToolJob(job, scope[1], provider, kind);
            if (!wait) break;
            waitStarted = undefined;
            if (canReadLocalReceipt(job)) await waitForRetryDelay(localCreationReadDelay(job), options?.signal);
        } else if (wait && job.state === "running") {
            await waitForRetryDelay(localCreationReadDelay(job, waitStarted), options?.signal);
            waitStarted = Date.now();
            job = await readReceipt(scope, options, true);
        } else break;
    }
    return { task: projectJob(id, job), job };
}
