import { toolChannelModels } from "./tool-channels";
import { readToolTask, submitToolTask, toolTaskId } from "./tool-jobs";
import { PRODUCT_NAME } from "@/lib/product-brand";
import { createClientId } from "@/lib/client-id";
import { generationTaskShowsProgress, generationTaskStatusLabel } from "@/lib/generation-task-display";
import {
    IMAGE_RESOLUTIONS,
    imagePresetForRatio,
    imagePresetValue,
    imageQualityForSelection,
    imageSizePresets,
} from "@/lib/image-size-presets";
import { imageRatioForSize } from "@/lib/image-resolution-tiers";
import { modelCapabilityConfigFor } from "@/lib/model-capabilities";
import { configuredModelDisplayName, resolveModelGenerationDefaults } from "@/lib/model-selection";
import { seedreamFamily } from "@/lib/seedream-image";
import { canRecoverTaskOutcome, readTaskOutcome, taskOutcomeCopy } from "@/lib/task-outcome";
import { parseBackendGenerationResult, submitBackendGenerationTask } from "@/services/api/generation-task";
import {
    getResourceBlob,
    ownedResourceIdFromMediaRef,
    resourceFileUrl,
    resourceIdFromStorageKey,
    resourceStorageKey,
    uploadResourceFile,
} from "@/services/api/resources";
import {
    cancelGenerationTask,
    findGenerationTaskByOperation,
    queryGenerationTask,
    recoverTask,
    waitForGenerationTask,
    type GenerationTask,
} from "@/services/api/task-center";
import {
    effectiveConfigForCustomChannels,
    modelOptionName,
    resolveModelChannel,
    useConfigStore,
    type AiConfig,
} from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import { availableToolModels } from "./model-policy";

export type AtelierMode = "image" | "video" | "text";

export type AtelierModel = {
    motionKind?: "image" | "video";
    id: string;
    label: string;
    preferred: boolean;
    ratios: string[];
    resolutions: string[];
    durations: string[];
    supportsImageReference?: boolean;
    supportsMask?: boolean;
    supportsFirstFrame?: boolean;
    maxImages?: number;
    priority?: number;
    highestQuality?: string;
    effort?: string;
    loopFrames?: boolean;
    previewOnly?: boolean;
    limits?: Record<string, Record<string, Record<string, string[]>>>;
    supportsImageLayers?: boolean;
    supportsMotionReference?: boolean;
    supportsMotionControl?: boolean;
    supportsVideoAudio?: boolean;
};

export type AtelierReference = {
    url?: string;
    file?: Blob;
    name?: string;
    resourceId?: string;
    mimeType?: string;
    width?: number;
    height?: number;
    durationMs?: number;
};

export type AtelierGenerationRequest = {
    toolId: string;
    mode: AtelierMode;
    prompt: string;
    model?: string;
    images?: AtelierReference[];
    videos?: AtelierReference[];
    audios?: AtelierReference[];
    mask?: AtelierReference;
    textHistory?: { role: "user" | "assistant" | "system"; content: string }[];
    clientOperationId?: string;
    options?: {
        aspectRatio?: string;
        resolution?: string;
        size?: string;
        durationSeconds?: number | string;
        quality?: string;
        effort?: string;
        transparentBackground?: boolean;
        generateAudio?: boolean;
        watermark?: boolean;
        count?: number;
        videoOperation?: string;
        imageLayers?: boolean;
    };
};

export type AtelierGenerationOptions = {
    report?: (status: string) => void;
    projectId?: string;
    signal?: AbortSignal;
    toolId?: string;
};

export type AtelierTask = {
    id: string;
    toolId: string;
    mode: AtelierMode;
    status: GenerationTask["status"];
    label: string;
    progress?: number;
    error?: string;
    canRecover: boolean;
    model?: string;
    createdAt: string;
    updatedAt: string;
};

export type AtelierMedia = {
    url: string;
    resourceId?: string;
    blob?: Blob;
    mimeType?: string;
    width?: number;
    height?: number;
    durationMs?: number;
};

export type AtelierImageLayer = {
    imageIndex: number;
    name?: string;
    type?: string;
    zIndex?: number;
    boundingBox?: number[];
};

export type AtelierGenerationResult = {
    task: AtelierTask;
    images: AtelierMedia[];
    imageLayers?: AtelierImageLayer[];
    video?: AtelierMedia;
    text?: string;
};

const TOOL_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const layerTools = new Set(["layers", "image-extract", "svg-editor", "parallax-poster", "character-parts"]);
const TASK_OPERATION = /^atelier:([a-z0-9][a-z0-9-]{0,63}):[A-Za-z0-9_:-]+$/;
const defaultModelKey = { image: "imageModel", video: "videoModel", text: "textModel" } as const;

function currentConfig() {
    return effectiveConfigForCustomChannels(useConfigStore.getState().config, useUserStore.getState().features.customChannelsEnabled);
}

function validMode(value: unknown): value is AtelierMode {
    return value === "image" || value === "video" || value === "text";
}

function supportsImageLayers(model: string) {
    // Match the model families already exposed by CatsTV's Seedream settings.
    return ["5.5", "pro", "flash"].includes(seedreamFamily(model));
}

export function atelierModelOptions(config: AiConfig, mode: AtelierMode): AtelierModel[] {
    if (!validMode(mode)) throw new Error("当前工具不支持这种生成方式");
    const preferred = config[defaultModelKey[mode]];
    return availableToolModels(config, mode).map((id) => {
        const capability = modelCapabilityConfigFor(config, id);
        const declaredText = mode === "text"
            ? resolveModelChannel(config, id).modelProfiles?.find((profile) => profile.model === modelOptionName(id))?.capabilityConfig?.text
            : undefined;
        const image = mode === "image" ? capability.image : undefined;
        const video = mode === "video" ? capability.video : undefined;
        const presets = image ? imageSizePresets(image) : [];
        const videoReferences = video?.operationReferences?.reference_to_video;
        const supportsMotionReference = Boolean(video?.operations.includes("reference_to_video")
            && (videoReferences?.maxImages ?? video.references.maxImages) > 0
            && (videoReferences?.maxVideos ?? video.references.maxVideos) > 0);
        const ratios = image
            ? [...new Set([...presets.map((item) => item.ratio), ...image.size.values.map((size) => imageRatioForSize(size) || size).filter((size) => size.includes(":") || size === "auto")])]
            : video?.ratios ?? [];
        return {
            id,
            label: configuredModelDisplayName(config, id),
            preferred: id === preferred,
            ratios,
            resolutions: image ? [...new Set(presets.map((item) => item.tier.toUpperCase()))] : video?.resolutions ?? [],
            durations: (video?.duration.values ?? []).map(String),
            supportsImageLayers: mode === "image" && supportsImageLayers(id),
            maxImages: image?.references.maxImages ?? video?.operationReferences?.image_to_video?.maxImages ?? video?.references.maxImages,
            supportsFirstFrame: !!video?.operations.includes("image_to_video") && (video.operationReferences?.image_to_video?.maxImages ?? video.references.maxImages) > 0,
            supportsMask: image?.references.maskSupported,
            highestQuality: image?.quality.supported ? image.quality.values.find(value => /^(high|hd|最高)$/i.test(value)) : undefined,
            supportsMotionReference,
            supportsMotionControl: video?.operations.includes("motion_control"),
            supportsVideoAudio: video?.generateAudio.supported,
            supportsImageReference: mode === "text"
                ? declaredText?.references && declaredText.references.maxImages > 0
                : (image?.references.maxImages ?? video?.references.maxImages ?? 0) > 0,
        };
    });
}

export function listAtelierModels(mode: AtelierMode) {
    return [...atelierModelOptions(currentConfig(), mode), ...toolChannelModels(mode)];
}

export function toolGenerationConfig(config: AiConfig, request: AtelierGenerationRequest): AiConfig {
    const { mode, options } = request;
    const models = atelierModelOptions(config, mode).filter(option => {
        if (mode !== "video" && request.images?.length && option.supportsImageReference === false) return false;
        if (request.mask && !option.supportsMask) return false;
        if (mode === "image" && option.maxImages != null && (request.images?.length ?? 0) > option.maxImages) return false;
        if (options?.videoOperation === "image_to_video") return option.supportsFirstFrame;
        if (options?.videoOperation === "motion_control") return option.supportsMotionControl;
        if (options?.videoOperation === "reference_to_video") return option.supportsMotionReference;
        return true;
    }).map(option => option.id);
    const requestedModel = request.model?.trim();
    if (request.model != null && !models.includes(requestedModel || "")) throw new Error("所选模型当前不可用，请重新选择模型。");
    const preferred = config[defaultModelKey[mode]];
    const model = requestedModel || (models.includes(preferred) ? preferred : models[0]);
    if (!model) throw new Error(`当前没有可用模型，请在 ${PRODUCT_NAME} 的模型设置中配置。`);

    const defaults = resolveModelGenerationDefaults(config, model, mode === "text" ? undefined : mode, {}, config);
    if (mode === "text") return { ...config, model };

    const ratio = options?.aspectRatio?.trim().toLowerCase();
    const resolution = options?.resolution?.trim().toLowerCase();
    if (mode === "video") {
        return {
            ...config,
            ...defaults,
            model,
            size: options?.size || ratio || defaults.size || config.size,
            vquality: resolution?.replace(/p$/i, "") || defaults.vquality || config.vquality,
            videoDraft: "false",
            videoSeconds: options?.durationSeconds == null ? defaults.videoSeconds ?? config.videoSeconds : String(options.durationSeconds),
            videoGenerateAudio: options?.generateAudio == null ? defaults.videoGenerateAudio ?? config.videoGenerateAudio : String(options.generateAudio),
            videoWatermark: options?.watermark == null ? defaults.videoWatermark ?? config.videoWatermark : String(options.watermark),
        };
    }

    if (options?.imageLayers) {
        if (!layerTools.has(request.toolId) || !supportsImageLayers(model)) throw new Error("所选模型当前不支持原生图层拆分");
        return {
            ...config,
            ...defaults,
            model,
            size: options.size || "auto",
            count: "1",
            transparentBackground: "false",
            seedreamOutputFormat: "png",
            seedreamMode: "layers",
        };
    }

    const image = modelCapabilityConfigFor(config, model).image;
    const tier = IMAGE_RESOLUTIONS.find((item) => item === resolution);
    const presets = image ? imageSizePresets(image) : [];
    const exactPreset = presets.find((item) => item.ratio === ratio && item.tier.toLowerCase() === resolution);
    const customPreset = !exactPreset && tier && ratio && ratio !== "auto" && image?.size.parameter === "size" && image.size.allowCustom
        ? imagePresetForRatio(tier, ratio)
        : undefined;
    const selection = exactPreset ?? customPreset
        ?? (ratio && image?.size.parameter === "size" ? presets.find((item) => item.ratio === ratio) : undefined);
    const namedAdaptiveTier = image?.size.parameter === "size" && (!ratio || ratio === "auto")
        ? image.size.values.find((value) => value.toLowerCase() === resolution)
        : undefined;
    const size = options?.size || namedAdaptiveTier || (selection && image ? imagePresetValue(image, selection) : ratio);
    const resolutionQuality = image?.quality.supported
        ? (tier && imageQualityForSelection(image, tier)) || image.quality.values.find((value) => value.toLowerCase() === resolution)
        : undefined;
    return {
        ...config,
        ...defaults,
        model,
        size: size || defaults.size || config.size,
        count: options?.count == null ? "1" : String(options.count),
        seedreamMode: "image",
        quality: options?.quality || (image?.quality.supported === false ? "auto" : resolutionQuality || defaults.quality || config.quality),
        transparentBackground: options?.transparentBackground == null ? defaults.transparentBackground ?? config.transparentBackground : String(options.transparentBackground),
    };
}

function operationId(toolId: string, identity = createClientId()) {
    const operation = `atelier:${toolId}:${identity}`;
    if (!TOOL_ID.test(toolId) || !TASK_OPERATION.test(operation) || operation.length > 128) throw new Error("工具任务标识无效");
    return operation;
}

async function prepareMediaReference(
    media: AtelierReference,
    kind: "image" | "video" | "audio",
    operation: string,
    slot: string,
    signal?: AbortSignal,
) {
    signal?.throwIfAborted();
    const url = media.url?.trim() || "";
    const resourceId = media.resourceId?.trim() || ownedResourceIdFromMediaRef(undefined, url);
    const name = media.name?.trim() || (media.file instanceof File ? media.file.name : "") || kind;
    const metadata = { width: media.width, height: media.height, durationMs: media.durationMs };
    const reference = { ...metadata, id: `${operation}:${slot}`, name, type: media.mimeType || media.file?.type || "", url: "", dataUrl: "" };
    if (resourceId) return { ...reference, storageKey: resourceStorageKey(resourceId) };
    if (!media.file && /^https?:\/\//i.test(url)) return { ...reference, url };

    let file = media.file;
    if (!file && (url.startsWith("data:") || url.startsWith("blob:"))) {
        const response = await fetch(url, { signal, credentials: "omit" });
        if (!response.ok) throw new Error(`无法读取参考素材「${name}」`);
        file = await response.blob();
    }
    if (!(file instanceof Blob)) throw new Error(`参考素材「${name}」需要上传文件或有效的链接`);
    const resource = await uploadResourceFile(file, kind, { ...metadata, fileName: name }, undefined, signal);
    return { ...reference, storageKey: resourceStorageKey(resource.id), type: resource.mimeType || reference.type || file.type, bytes: file.size };
}

export async function prepareAtelierGeneration(request: AtelierGenerationRequest, options: AtelierGenerationOptions = {}, config = currentConfig()): Promise<Parameters<typeof submitBackendGenerationTask>[0]> {
    if (!request || !validMode(request.mode)) throw new Error("当前工具不支持这种生成方式");
    if (typeof request.prompt !== "string" || !request.prompt.trim()) throw new Error("请输入生成要求");
    const id = operationId(request.toolId, request.clientOperationId);
    const taskConfig = toolGenerationConfig(config, request);
    const { signal, projectId, toolId } = options;
    if (toolId && toolId !== request.toolId) throw new Error("生成请求与当前工具不一致");
    const prepare = (input: AtelierReference[] = [], kind: "image" | "video" | "audio") =>
        Promise.all(input.map((media, index) => prepareMediaReference(media, kind, id, `${kind}:${index}`, signal)));
    const [referenceImages, referenceVideos, referenceAudios, mask] = await Promise.all([
        prepare(request.images, "image"),
        prepare(request.videos, "video"),
        prepare(request.audios, "audio"),
        request.mask && prepareMediaReference(request.mask, "image", id, "mask", signal),
    ]);

    return {
        projectId,
        mode: request.mode,
        prompt: request.prompt.trim(),
        config: taskConfig,
        referenceImages,
        referenceVideos,
        referenceAudios,
        mask,
        textHistory: request.mode === "text" ? request.textHistory : undefined,
        signal,
        clientOperationId: id,
        metadata: {
            source: `tool-atelier-${request.toolId}`,
            ...(request.mode === "video" && request.options?.videoOperation ? {
                videoEditOperation: request.options.videoOperation,
                videoReferenceOrder: [...referenceImages, ...referenceVideos, ...referenceAudios].map((media) => media.id),
            } : {}),
        },
    };
}

function atelierTask(task: GenerationTask, expectedToolId?: string): AtelierTask {
    const toolId = TASK_OPERATION.exec(task.clientOperationId || "")?.[1];
    const mode = task.type.startsWith("canvas_") ? task.type.slice("canvas_".length) : "";
    if (!toolId || !validMode(mode) || (expectedToolId && expectedToolId !== toolId)) throw new Error("这条任务不属于当前工具");
    const outcome = readTaskOutcome(task);
    return {
        id: task.id,
        toolId,
        mode,
        status: task.status,
        label: generationTaskStatusLabel(task),
        progress: Number.isFinite(task.progress) && generationTaskShowsProgress(task) ? task.progress : undefined,
        error: outcome?.phase === "failed" ? taskOutcomeCopy(outcome).reason : task.error,
        canRecover: canRecoverTaskOutcome(outcome),
        model: task.model,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
    };
}

export async function submitAtelierGeneration(request: AtelierGenerationRequest, options?: AtelierGenerationOptions): Promise<AtelierTask> {
    if (request.model?.startsWith("tool-local:")) {
        const operation = operationId(request.toolId, request.clientOperationId);
        return submitToolTask(request, options, operation, async (item, index) => {
            const media = await prepareMediaReference(item, "image", operation, `image:${index}`, options?.signal);
            const id = "storageKey" in media && resourceIdFromStorageKey(media.storageKey);
            if (!id) throw new Error("请先将参考图导入素材库或上传本机图片。");
            return id;
        });
    }
    const prepared = await prepareAtelierGeneration(request, options);
    return atelierTask(await submitBackendGenerationTask(prepared), request.toolId);
}

function assertProject(task: GenerationTask, options?: AtelierGenerationOptions) {
    if (options && Object.hasOwn(options, "projectId") && (task.projectId || "") !== (options.projectId || "")) {
        throw new Error("这条任务不属于当前画布");
    }
}

async function findAtelierTask(taskId: string, options?: AtelierGenerationOptions) {
    const task = await queryGenerationTask(taskId, { signal: options?.signal });
    assertProject(task, options);
    return { task, view: atelierTask(task, options?.toolId) };
}

export async function getAtelierGeneration(taskId: string, options?: AtelierGenerationOptions) {
    if (taskId.startsWith("tool-local:")) return (await readToolTask(taskId, options)).task;
    return (await findAtelierTask(taskId, options)).view;
}

export async function findAtelierGeneration(toolId: string, identity: string, options: AtelierGenerationOptions = {}) {
    if (options.toolId && options.toolId !== toolId) throw new Error("生成请求与当前工具不一致");
    const task = await findGenerationTaskByOperation(operationId(toolId, identity), options.projectId || "", options.signal);
    if (task) return atelierTask(task, toolId);
    const id = await toolTaskId(toolId, operationId(toolId, identity));
    return readToolTask(id, options).then(result => result.task, () => undefined);
}

export async function cancelAtelierGeneration(taskId: string, options?: AtelierGenerationOptions) {
    if (taskId.startsWith("tool-local:")) {
        throw new Error("已停止等待，渠道任务可能仍在运行。");
    }
    const { view } = await findAtelierTask(taskId, options);
    options?.signal?.throwIfAborted();
    return atelierTask(await cancelGenerationTask(taskId), view.toolId);
}

function projectMedia(item: { dataUrl?: string; url?: string; storageKey?: string; width?: number; height?: number; mimeType?: string; durationMs?: number } | undefined, kind: "image" | "video"): AtelierMedia | undefined {
    if (!item) return undefined;
    const resourceId = resourceIdFromStorageKey(item.storageKey) || ownedResourceIdFromMediaRef(undefined, item.url);
    const inline = item.dataUrl?.startsWith(`data:${kind}/`) ? item.dataUrl : "";
    const remote = /^https?:\/\//i.test(item.url || "") ? item.url : "";
    const url = resourceId ? resourceFileUrl(resourceId) : inline || remote;
    return url ? { url, resourceId: resourceId || undefined, mimeType: item.mimeType, width: item.width, height: item.height, durationMs: item.durationMs } : undefined;
}

function projectImageLayers(value: unknown, positions: ReadonlyMap<number, number>): AtelierImageLayer[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const layers: AtelierImageLayer[] = [];
    const seen = new Set<number>();
    for (const entry of value) {
        if (!entry || typeof entry !== "object" || !Number.isInteger(entry.imageIndex)) continue;
        const position = positions.get(entry.imageIndex);
        if (position === undefined || seen.has(position)) continue;
        seen.add(position);
        const bounds: unknown = entry.bounding_box?.absolute ?? entry.bounding_box;
        layers.push({
            imageIndex: position,
            name: typeof entry.name === "string" ? entry.name : undefined,
            type: typeof entry.layer_type === "string" ? entry.layer_type : typeof entry.type === "string" ? entry.type : undefined,
            zIndex: typeof entry.z_index === "number" && Number.isFinite(entry.z_index) ? entry.z_index : undefined,
            boundingBox: Array.isArray(bounds) && bounds.length === 4 && bounds.every((coordinate) => Number.isFinite(coordinate)) ? [...bounds] : undefined,
        });
    }
    return layers.length ? layers : undefined;
}

export function projectAtelierResult(task: GenerationTask): AtelierGenerationResult {
    const view = atelierTask(task);
    const result = parseBackendGenerationResult(task);
    const positions = new Map<number, number>();
    const images: AtelierMedia[] = [];
    if (view.mode === "image") {
        result.images?.forEach((item, index) => {
            const media = projectMedia(item, "image");
            if (!media) return;
            positions.set(index, images.length);
            images.push(media);
        });
    }
    const imageLayers = view.mode === "image"
        ? projectImageLayers((result as { imageLayers?: unknown }).imageLayers, positions)
        : undefined;
    const video = view.mode === "video" ? projectMedia(result.video, "video") : undefined;
    const text = view.mode === "text" ? result.text : undefined;
    if (view.mode === "image" && !images.length) throw new Error("任务没有返回图片");
    if (view.mode === "video" && !video) throw new Error("任务没有返回视频");
    if (view.mode === "text" && typeof text !== "string") throw new Error("任务没有返回文本");
    return { task: view, images, imageLayers, video, text };
}

async function includeMediaBlob(media: AtelierMedia, signal?: AbortSignal): Promise<AtelierMedia> {
    // Some image APIs return an inline key pose (or an animated GIF) rather
    // than a resource ID. Read local data only, never fetch third-party URLs.
    if (!media.resourceId) {
        if (!/^data:image\/(?:png|jpe?g|webp|gif)[;,]/i.test(media.url)) return media;
        const response = await fetch(media.url, { signal, credentials: "omit" });
        if (!response.ok) throw new Error("无法读取渠道返回的图片。");
        const blob = await response.blob();
        signal?.throwIfAborted();
        return { ...media, blob, mimeType: blob.type };
    }
    const blob = await getResourceBlob(resourceStorageKey(media.resourceId), { signal });
    signal?.throwIfAborted();
    if (!blob) throw new Error("暂时无法读取任务生成的素材，请重新打开该任务。");
    return { ...media, blob, mimeType: media.mimeType || blob.type };
}

export async function readAtelierGeneration(taskId: string, options?: AtelierGenerationOptions): Promise<AtelierGenerationResult> {
    if (taskId.startsWith("tool-local:")) {
        const { job, task } = await readToolTask(taskId, options, true);
        if (task.status !== "succeeded") throw new Error(task.error || task.label);
        if (job.kind === "text" && job.text) return { task, text: job.text, images: [] };
        if (job.layerIds?.length || job.settings?.imageEdit === "layers") {
            const { arrangeLayers } = await import("@/services/canvas-image-edit");
            const signal = options?.signal ?? new AbortController().signal;
            const parts = await Promise.all((job.layerIds || []).map(async resourceId => {
                const blob = await getResourceBlob(resourceStorageKey(resourceId), { signal });
                if (!blob) throw new Error("无法读取图层素材");
                return { blob, resourceId, label: "" };
            }));
            const layers = await arrangeLayers(parts, parts.length, signal);
            return {
                task,
                images: layers.map(({ blob, resourceId }) => ({ blob, resourceId, url: resourceId ? resourceFileUrl(resourceId) : "", mimeType: blob.type })),
                imageLayers: layers.map(({ label }, imageIndex) => ({ imageIndex, name: label, type: imageIndex ? "foreground" : "background" })),
            };
        }
        if (!job.resourceId) throw new Error("渠道没有返回可读取的结果");
        const media = await includeMediaBlob({ resourceId: job.resourceId, url: resourceFileUrl(job.resourceId) }, options?.signal);
        return job.kind === "video" ? { task, video: media, images: [] } : { task, images: [media] };
    }
    const { task, view } = await findAtelierTask(taskId, options);
    const signal = options?.signal;
    const initialTask = view.canRecover ? await recoverTask(taskId, { signal }) : task;
    const completed = await waitForGenerationTask(taskId, { signal, initialTask });
    const result = projectAtelierResult(completed);
    const [images, video] = await Promise.all([
        Promise.all(result.images.map((image) => includeMediaBlob(image, signal))),
        result.video && includeMediaBlob(result.video, signal),
    ]);
    return { ...result, images, video };
}
