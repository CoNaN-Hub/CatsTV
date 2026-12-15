// Runs in the isolated tool frame. The request function is the authenticated host port.
const modelTypes = { image: "Image", video: "Video", text: "Chat" };
const modes = Object.keys(modelTypes);
const needsImageInput = new Set([
    "edit", "cutout-repair", "local-edit", "layers", "image-extract", "character-parts", "character-actions",
    "eight-directions", "map-stitch", "map-border-expand", "collage-studio", "form-fill",
]);
const terminalStatuses = new Set(["succeeded", "failed", "cancelled", "text_replay"]);
const isNetworkMedia = /^(https?:|data:)/i;

function makeModelConfig(mode, model) {
    return {
        id: model.id,
        modelName: model.label,
        provider: model.label,
        type: modelTypes[mode],
        enabled: true,
        ratios: model.ratios.map((value) => value === "auto" ? "Auto" : value),
        resolutions: model.resolutions,
        durations: model.durations || [],
        chatCapabilities: mode === "text" ? { images: model.supportsImageReference } : undefined,
        supportsImageReference: model.supportsImageReference,
        supportsImageLayers: model.supportsImageLayers,
        supportsMotionReference: model.supportsMotionReference,
        supportsMotionControl: model.supportsMotionControl,
        supportsVideoAudio: model.supportsVideoAudio,
        beeftv: true,
    };
}

async function reference(input, signal) {
    if (input instanceof Blob) return { file: input, name: input.name };
    if (typeof input === "object" && input) {
        if (input.resourceId) return { resourceId: input.resourceId, name: input.name };
        if (input.file instanceof Blob) return { file: input.file, name: input.name || input.file.name };
        input = input.url || input.dataUrl || input.originalUrl || input.content || "";
    }
    if (typeof input !== "string" || !input.trim()) return undefined;
    const url = input.trim();
    if (isNetworkMedia.test(url)) return { url };
    if (url.startsWith("blob:") || url.startsWith("asset:")) {
        const response = await fetch(url, { signal, credentials: "omit" });
        if (!response.ok) throw new Error("无法读取参考素材");
        return { file: await response.blob() };
    }
    throw new Error("这项参考素材需要从文件重新导入");
}

async function referenceList(inputs, signal) {
    return (await Promise.all(inputs.map((item) => reference(item, signal)))).filter(Boolean);
}

function outputUrl(item) {
    return item.blob instanceof Blob ? URL.createObjectURL(item.blob) : item.url;
}

function backgroundOption(value) {
    if (value === "transparent") return true;
    if (value === "opaque") return false;
    return undefined;
}

function channelSettings(settings) {
    return {
        aspectRatio: settings.ratio,
        resolution: settings.resolution,
        durationSeconds: settings.duration ? Number.parseFloat(settings.duration) : undefined,
        quality: settings.gptImageQuality,
        transparentBackground: backgroundOption(settings.gptImageBackground),
        count: Number(settings.batchCount || settings.count || 1),
    };
}

function motionOptions(config, settings, prompt) {
    const exact = config.supportsMotionControl;
    const orientation = settings.klingMotionControlCharacterOrientation === "video"
        ? "角色朝向随参考视频变化。"
        : "尽量保持角色图中的角色朝向和构图。";
    const keepSound = settings.klingVideoKeepSound === "yes";
    const inputResolution = settings.klingMotionControlMode;
    const resolutions = config.resolutions || [];
    const resolution = resolutions.find((value) => value.toLowerCase() === String(inputResolution).toLowerCase())
        || (inputResolution === "pro" ? resolutions.at(-1) : undefined);
    const actionPrompt = [
        "第一张参考图片定义角色的外观、服装、色彩和细节。保持角色身份、体型和风格一致。",
        "第一段参考视频只提供动作、节奏和身体姿态。把动作迁移给参考图片中的角色，保留角色图的场景和美术风格。",
        orientation,
        ...(keepSound && config.supportsVideoAudio ? ["如模型支持，保留参考视频原声或使声音与参考动作节奏一致。"] : []),
        prompt,
    ].filter(Boolean).join("\n");
    return {
        model: config.id,
        prompt: exact ? [prompt, orientation].filter(Boolean).join("\n") : actionPrompt,
        options: {
            videoOperation: exact ? "motion_control" : "reference_to_video",
            resolution,
            generateAudio: config.supportsVideoAudio ? keepSound : undefined,
            watermark: settings.klingMotionControlWatermarkEnabled,
        },
    };
}

// Keep controls usable before a source exists. Never create a placeholder project
// (it would enable image actions and get saved as a real draft).
function useEditModels(React, project, setProject, images, chats, busy) {
    const [pending, setPending] = React.useState({});
    const settings = project || pending;
    const isBusy = busy.current;
    const imageModelId = settings.imageModelId || images[0]?.id || "";
    const chatModelId = settings.chatModelId || chats[0]?.id || "";
    // The catalog may arrive after upload. Fill only empty fields, so a missing
    // channel never silently switches an existing project to another provider.
    React.useEffect(() => {
        if (!project || isBusy || (project.imageModelId === imageModelId && project.chatModelId === chatModelId)) return;
        setProject(prev => prev === project ? { ...prev, imageModelId, chatModelId } : prev);
    }, [project, setProject, imageModelId, chatModelId, isBusy]);
    function update(change) {
        if (busy.current) return;
        if (project) setProject(prev => prev && { ...prev, ...change });
        else setPending(prev => ({ ...prev, ...change }));
    }
    // The browser channel chooses its own output size (see submitToolTask).
    const canSetSize = Boolean(imageModelId) && !imageModelId.startsWith("tool-local:gemini-web:");
    return [{ ...settings, imageModelId, chatModelId }, update, canSetSize];
}

export function attachAtelierGeneration({ toolId, request, eventTarget = globalThis, resolveOwnedMedia }) {
    let modelConfigs = [];
    const active = new Map();

    async function listModels() {
        const groups = await Promise.all(modes.map(async (mode) => {
            const models = await request("models", { mode });
            const preferred = (model) => Number(Boolean(model.preferred))
                + (toolId === "motion" && model.supportsMotionControl ? 2 : 0);
            return models.filter(model => {
                if (mode === "image" && needsImageInput.has(toolId)) return model.supportsImageReference !== false;
                if (mode === "text" && toolId !== "svg-editor" && toolId !== "script") return model.supportsImageReference !== false;
                if (mode === "video" && toolId === "motion") return model.supportsMotionControl || model.supportsMotionReference;
                return true;
            }).sort((left, right) => preferred(right) - preferred(left))
                .map((model) => makeModelConfig(mode, model));
        }));
        modelConfigs = groups.flat();
        return modelConfigs;
    }

    function installModelCatalog(apiManager, models = modelConfigs) {
        modelConfigs = models;
        apiManager.getConfigs = () => [...modelConfigs];
        apiManager.getConfigsByType = (type) => modelConfigs.filter((item) => item.type === type);
        apiManager.getConfigById = (id) => modelConfigs.find((item) => item.id === id);
        apiManager.getGlobalApiKey = () => "";
        apiManager.getEffectiveApiKey = () => "";
        apiManager.getGlobalBaseUrl = () => "";
        apiManager.getResolvedModelBaseUrl = () => "";
        apiManager.notifyListeners();
    }

    // Some renderer pickers merge their own provider presets into apiConfigs.
    // Keep each workspace's capability filter, but resolve labels and ids only through the host.
    function pickerModels(candidates) {
        const ids = new Set(candidates.map(item => item.id));
        return modelConfigs.filter(config => ids.has(config.id));
    }

    function layerPicker(models, selection) {
        const options = pickerModels(models)
            .filter(config => config.type === "Image" && config.supportsImageLayers && config.supportsImageReference !== false)
            .map(config => ({ value: config.id, label: config.modelName }));
        const current = options.find(option => option.value === selection) || options[0];
        if (!current) options.push({ value: "", label: "暂无可用的拆层模型", disabled: true });
        return { options, value: current?.value || "", label: current?.label };
    }

    function cancelTask(taskId) {
        const controller = active.get(taskId);
        if (!controller) return;
        controller.abort();
        void request("generate-cancel", { taskId }).catch(() => {});
    }

    function cancelPolling({ detail }) {
        if (typeof detail?.taskId === "string") cancelTask(detail.taskId);
    }

    eventTarget.addEventListener?.("cancelPolling", cancelPolling);

    async function execute(payload, { signal, onProgress, onRemoteTaskId, shouldCancel } = {}) {
        signal?.throwIfAborted();
        if (shouldCancel?.()) throw new DOMException("已取消生成", "AbortError");
        const clientOperationId = payload.clientOperationId || crypto.randomUUID();
        let task;
        try {
            task = await request("generate-submit", { ...payload, toolId, clientOperationId });
        } catch (error) {
            task = await request("generate-find", { clientOperationId }).catch(() => undefined);
            if (!task) throw error;
        }
        const controller = new AbortController();
        active.set(task.id, controller);
        const abort = () => cancelTask(task.id);
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) abort();
        try {
            onRemoteTaskId?.(task.id);
            while (true) {
                if (shouldCancel?.()) abort();
                controller.signal.throwIfAborted();
                if (typeof task.progress === "number") onProgress?.(task.progress);
                if (terminalStatuses.has(task.status) || task.canRecover) break;
                await new Promise((resolve) => setTimeout(resolve, 1000));
                controller.signal.throwIfAborted();
                task = await request("generate-status", { taskId: task.id });
            }
            if (!task.canRecover && task.status !== "succeeded") throw new Error(task.error || task.label || "生成失败");
            const result = await request("generate-result", { taskId: task.id });
            if (shouldCancel?.()) throw new DOMException("已取消生成", "AbortError");
            controller.signal.throwIfAborted();
            onProgress?.(100);
            return result;
        } finally {
            signal?.removeEventListener("abort", abort);
            active.delete(task.id);
        }
    }

    async function runEditImage(base, prompt, config, ratio, resolution, settings = {}) {
        const images = await referenceList([base, ...(settings.refImages || [])], settings.signal);
        const masks = settings.markerMasks || [];
        if (masks.length > 1) throw new Error("当前改图任务支持一张编辑遮罩");
        const marker = masks[0];
        const maskSource = marker?.mask && (isNetworkMedia.test(marker.mask) ? marker.mask : `data:image/png;base64,${marker.mask}`);
        const mask = maskSource ? { ...(await reference(maskSource, settings.signal)), width: marker.width, height: marker.height } : undefined;
        const result = await execute({
            mode: "image",
            prompt,
            model: config?.id,
            images,
            mask,
            options: { ...channelSettings(settings.sourceSettings || {}), aspectRatio: ratio, resolution },
        }, settings);
        return result.images.map(outputUrl);
    }

    async function runImageLayers({ imageUrl, layerCount, imageConfig, naturalWidth, naturalHeight, onStatus, shouldCancel, signal, prompt }) {
        const result = await execute({
            mode: "image",
            prompt: [`将参考图分离成 ${layerCount} 个独立的前景和背景图层。每个图层保留原图中的画面位置、可见纹理和透明边缘。`, prompt].filter(Boolean).join("\n"),
            model: imageConfig.id,
            images: await referenceList([imageUrl], signal),
            options: { imageLayers: true },
        }, {
            shouldCancel, signal,
            onRemoteTaskId: () => onStatus?.("正在拆分透明图层…", 4),
            onProgress: (progress) => onStatus?.("正在拆分透明图层…", progress),
        });
        const layers = (result.imageLayers || []).filter((layer) => ![layer.name, layer.type]
            .some((value) => /^(?:original|composite|merged|原图|合成图)$/i.test(value?.trim() || "")));
        if (!layers.length) throw new Error("模型没有返回可识别的独立图层。");
        const blobs = await Promise.all(layers.map(async (layer) => {
            const media = result.images[layer.imageIndex];
            let blob = media?.blob;
            if (!blob && media?.url?.startsWith("data:image/")) {
                const response = await fetch(media.url, { credentials: "omit" });
                if (response.ok) blob = await response.blob();
            }
            if (!(blob instanceof Blob)) throw new Error("暂时无法读取模型返回的图层文件。");
            if (!layer.boundingBox || !(naturalWidth > 0 && naturalHeight > 0)) return blob;
            const image = await createImageBitmap(blob);
            try {
                if (image.width === naturalWidth && image.height === naturalHeight) return blob;
                const canvas = document.createElement("canvas");
                canvas.width = naturalWidth;
                canvas.height = naturalHeight;
                const context = canvas.getContext("2d");
                if (!context) throw new Error("无法还原图层位置。");
                context.drawImage(image, layer.boundingBox[0], layer.boundingBox[1]);
                return await new Promise((resolve, reject) => canvas.toBlob(
                    (value) => value ? resolve(value) : reject(new Error("无法生成对齐原图的图层文件。")),
                    "image/png",
                ));
            } finally {
                image.close();
            }
        }));
        const background = layers.findIndex(layer => [layer.type, layer.name].some(value => /background|背景|^bg$/i.test(value || "")));
        return { blobs, names: layers.map((layer, index) => layer.name || `图层 ${index + 1}`), background };
    }

    async function splitArtwork({ channel, imageUrl, layerCount = 4, prompt, signal, onStatus, width, height }) {
        const imageConfig = modelConfigs.find(config => config.id === channel && config.type === "Image" && config.supportsImageLayers);
        if (!imageConfig || imageConfig.supportsImageReference === false) throw new Error("请在 Cat‘s TV 中配置支持图层拆分的模型。");
        if (imageUrl instanceof Blob && !width) {
            const image = await createImageBitmap(imageUrl);
            width = image.width;
            height = image.height;
            image.close();
        }
        const { blobs, background } = await runImageLayers({
            imageUrl, imageConfig, layerCount, prompt, signal, onStatus, naturalWidth: width, naturalHeight: height,
        });
        // The 3D editor treats the first layer as the background. Character
        // slicing needs only foregrounds, in their original relative order.
        if (background === -1) return blobs;
        const foregrounds = blobs.filter((_, index) => index !== background);
        return toolId === "character-parts" ? foregrounds : [blobs[background], ...foregrounds];
    }

    async function runVision(config, prompt, images, signal, onText) {
        const result = await execute({
            mode: "text",
            prompt,
            model: config?.id,
            images: await referenceList(images || [], signal),
        }, { signal });
        onText?.(result.text);
        return result.text;
    }

    async function generate(node, callbacks = {}) {
        const settings = node.settings || {};
        const mode = node.type === "gen-video" || node.type === "motion-control" ? "video" : "image";
        const options = channelSettings(settings);
        const inputs = (await callbacks.getConnectedInputItems?.(node.id)) || [];
        const grouped = (kind) => inputs.filter((item) => (item.mediaType || item.type || "image") === kind);
        const images = await referenceList([...(settings.klingImages || []), ...grouped("image")]);
        const videos = await referenceList([settings.klingVideoFile || settings.klingVideoUrl, ...grouped("video")]);
        const audios = await referenceList(grouped("audio"));
        const isMotion = node.type === "motion-control";
        let model = settings.model;
        let prompt = node.prompt;
        if (isMotion) {
            const candidates = modelConfigs.filter((config) => config.supportsMotionControl || config.supportsMotionReference);
            const config = candidates.find((item) => item.id === model)
                || candidates.find((item) => item.supportsMotionControl) || candidates[0];
            if (!config) throw new Error("请先启用同时支持参考图与参考视频的 Cat‘s TV 视频模型。");
            const motion = motionOptions(config, settings, prompt);
            model = motion.model;
            prompt = motion.prompt;
            Object.assign(options, motion.options);
        }
        const updateNode = (update) => {
            if (callbacks.updateNode) callbacks.updateNode(node.id, update);
            else callbacks.setNodes?.((items) => items.map((item) => item.id === node.id ? { ...item, ...update } : item));
        };
        const historyId = crypto.randomUUID();
        let taskId;
        const putHistory = (entry) => callbacks.setHistory?.((items) => [entry, ...items.filter((item) => item.id !== entry.id)]);
        const base = {
            id: historyId,
            prompt: node.prompt,
            type: mode,
            sourceNodeId: node.id,
            studioTool: toolId,
            sceneGeneration: settings.sceneGeneration,
            modelName: modelConfigs.find((config) => config.id === model)?.modelName || model,
            timestamp: Date.now(),
        };
        putHistory({ ...base, url: "", status: "generating", progress: 0 });
        try {
            const result = await execute({ mode, prompt, model, images, videos, audios, options }, {
                onRemoteTaskId: (id) => { taskId = id; },
                onProgress: (progress) => putHistory({ ...base, url: "", remoteTaskId: taskId, status: "generating", progress }),
            });
            const outputs = mode === "image" ? result.images : [result.video];
            let content = "";
            for (const [index, media] of outputs.entries()) {
                const entry = {
                    ...base,
                    ...(index > 0 ? { id: crypto.randomUUID() } : {}),
                    url: outputUrl(media),
                    remoteTaskId: result.task.id,
                    beeftvResourceId: media.resourceId,
                    status: "completed",
                    progress: 100,
                    width: media.width,
                    height: media.height,
                };
                const localMedia = resolveOwnedMedia && media.blob ? await resolveOwnedMedia(media, entry) : undefined;
                const url = localMedia?.url || entry.url;
                if (!content) content = url;
                putHistory({ ...entry, ...localMedia, url, originalUrl: url, thumbnailUrl: mode === "image" ? entry.url : undefined });
            }
            updateNode({ isGenerating: false, status: "completed", progress: 100, content, errorMsg: "" });
            return result;
        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            putHistory({ ...base, url: "", remoteTaskId: taskId, status: "failed", errorMsg });
            updateNode({ isGenerating: false, status: "failed", errorMsg });
            throw error;
        }
    }

    function bindRunner(callbacks) {
        return {
            generate: (node) => generate(node, callbacks),
            runEditImage,
            runExpandImage: runEditImage,
            async generateChartBatch() {
                throw new Error("当前工具没有提供此生成方式");
            },
        };
    }

    return { listModels, installModelCatalog, pickerModels, useEditModels, layerPicker, splitArtwork, runEditImage, runImageLayers, runVision, generate, run: runEditImage, bindRunner };
}
