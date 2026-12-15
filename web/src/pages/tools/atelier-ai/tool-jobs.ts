import { waitForRetryDelay } from "@/lib/retry-delay";
import { toolCreationJob, type LocalCreationJob } from "@/services/api/local-creation";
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

function projectJob(id: string, job: LocalCreationJob): AtelierTask {
    if (job.kind === "audio") throw new Error("此工具不支持音频任务");
    const status = job.state === "completed" ? "succeeded" : job.state === "running" ? "running" : "failed";
    const now = new Date().toISOString();
    return {
        id, toolId: id.split(":")[1], mode: job.kind, model: job.settings?.model, status,
        label: job.detail || (status === "succeeded" ? "已完成" : status === "running" ? "生成中" : "请到渠道查看任务"),
        error: status === "failed" ? job.detail : undefined, canRecover: false, createdAt: now, updatedAt: now,
    };
}

export async function submitToolTask(request: AtelierGenerationRequest, options: AtelierGenerationOptions | undefined,
    operation: string, prepare: (item: AtelierReference, index: number) => Promise<string>) {
    const id = await toolTaskId(request.toolId, operation);
    const scope = jobScope(id, options);
    const model = toolChannelModels(request.mode).find(item => item.id === request.model);
    if (!model) throw new Error("所选模型已断开或不可用，请检查渠道连接");
    const { provider, rawModel, maxImages } = model;
    const settings = request.options;
    if (!request.prompt?.trim()) throw new Error("请输入生成指令");
    if (request.mask || (settings?.imageLayers && (!model.supportsImageLayers || request.images?.length !== 1)) || request.videos?.length || request.audios?.length || settings?.videoOperation) {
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
    const job = await toolCreationJob(...scope, {
        provider, model: rawModel, kind: request.mode, prompt, images, layers: settings?.imageLayers,
        ratio: sizeSupported && ratio && /^\d+:\d+$/.test(ratio) ? ratio : undefined,
        resolution: sizeSupported && resolution && /^(\d+(?:\.\d+)?k|\d+p)$/i.test(resolution) ? resolution : undefined,
        durationSeconds: request.mode === "video" ? Number(settings?.durationSeconds) || undefined : undefined,
    });
    return projectJob(id, job);
}

export async function readToolTask(id: string, options?: AtelierGenerationOptions, wait = false) {
    const scope = jobScope(id, options);
    let job = await toolCreationJob(...scope);
    const deadline = Date.now() + 35 * 60_000;
    while (true) {
        options?.signal?.throwIfAborted();
        if (job.state === "awaiting_confirmation") {
            const credits = job.confirmationCredits;
            if (credits == null || !window.confirm(`本次 Lovart 生成将消耗 ${credits} 积分，确认继续？`)) {
                throw new Error("未确认积分消耗，已停止本次操作。");
            }
            job = await toolCreationJob(...scope, { credits });
        } else if (job.state === "pending" && job.providerJobId && Date.now() < deadline) {
            if (wait) await waitForRetryDelay(2500, options?.signal);
            job = await toolCreationJob(...scope, { retrieve: true });
            if (!wait) break;
        } else if (wait && job.state === "running" && Date.now() < deadline) {
            await waitForRetryDelay(1000, options?.signal);
            job = await toolCreationJob(...scope);
        } else break;
    }
    return { task: projectJob(id, job), job };
}
