import { type CanvasCreationSettings, type CanvasNodeMetadata, CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { captureGenerationParameters } from "./canvas-node-metadata-contract";
import { canvasMediaNodeOrigin } from "./canvas-node-semantics";
import { resolveActiveCanvasImageHistoryItem } from "./canvas-image-history";
import { engines, toolEngines, type ImageTool, type ImageEdit } from "./image-edit";
import { externalProviderLabel, localCreationModelLabel } from "@/lib/creation-channels";

const actionTool: Partial<Record<ImageEdit["action"], ImageTool>> = { layers: "自动分层", animate: "动点做图", edit: "动点做图", expand: "AI 扩图", cutout: "智能抠图" };
export function hasResultSettings(node: CanvasNodeData) {
    const m = node.metadata;
    const origin = canvasMediaNodeOrigin(node);
    return !!(origin === "generated" || origin === "derived" || m?.externalCreation || m?.imageOperation || m?.generatedFromNodeId || m?.composerContent?.trim() || m?.prompt?.trim());
}

// Old edits recorded the engine and output label, but never their numeric parameters.
export function imageToolOf(node: CanvasNodeData): ImageTool | undefined {
    const m = node.metadata;
    if (node.type !== CanvasNodeType.Image) return;
    if (m?.imageOperation) return actionTool[m.imageOperation.request.action];
    if (!m?.generatedFromNodeId || !m.model) return;
    const engine = Object.keys(engines).find((k) => engines[k] === m.model);
    if (!engine) return;
    const label = node.title.split(" · ").at(-1) || "";
    const tool = /^(背景|前景 ?\d+)$/.test(label) ? "自动分层" : label.startsWith("动点做图") ? "动点做图" : label === "AI 扩图" || label === "智能抠图" ? label : undefined;
    return tool && toolEngines[tool].includes(engine) ? tool : undefined;
}

const operations = {
    concat: "合成视频",
    extend: "延长",
    inpaint: "局部修改",
    replace_element: "替换元素",
    camera_motion: "运镜",
    style_transfer: "风格迁移",
    text_to_video: "文生视频",
    image_to_video: "图生视频",
    reference_to_video: "参考视频",
    audio_to_video: "音频生视频",
    compare_versions: "对比版本",
    draft_to_final: "草稿成片",
};

export function capturedSettings(run?: CanvasNodeMetadata["nativeCreation"], saved?: CanvasCreationSettings) {
    if (!run && !saved) return undefined;
    const { model, ratio, resolution, durationSeconds, modelParams, thinking, voice, firstFrame, referenceNodeId, referenceResourceId, flowProjectUrl } = { ...run?.request, ...run, ...saved };
    return { model, ratio, resolution, durationSeconds, modelParams, thinking, voice, firstFrame, referenceNodeId, referenceResourceId, flowProjectUrl };
}

export function imageAspectWarning(node: CanvasNodeData) {
    if (node.type !== CanvasNodeType.Image || node.metadata?.status !== "success") return;
    const m = node.metadata;
    const active = resolveActiveCanvasImageHistoryItem(node);
    const source = active?.externalCreation ?? (!active?.taskId ? m.externalCreation : undefined);
    if (!source) return;
    const ratio = source.settings?.ratio ?? (source.runId && source.runId === m.nativeCreation?.id ? capturedSettings(m.nativeCreation)?.ratio : undefined);
    if (!ratio || !/^\d+:\d+$/.test(ratio)) return;
    const [w, h] = ratio.split(":").map(Number);
    const width = active?.naturalWidth ?? m.naturalWidth;
    const height = active?.naturalHeight ?? m.naturalHeight;
    if (w > 0 && h > 0 && width && height && Math.abs((width / height) / (w / h) - 1) > 0.02) {
        return `请求 ${ratio}，渠道返回 ${width} × ${height}，已保留原图。`;
    }
}

export function resultSettings(node: CanvasNodeData, archived?: CanvasCreationSettings) {
    const m = node.metadata || {};
    const active = node.type === CanvasNodeType.Image ? resolveActiveCanvasImageHistoryItem(node) : undefined;
    const external = active?.externalCreation || (!active?.taskId ? m.externalCreation : undefined);
    const currentRun = external?.runId && m.nativeCreation?.id === external.runId && m.nativeCreation.state === "completed" ? m.nativeCreation : undefined;
    const settings = capturedSettings(currentRun, archived ? { ...archived, ...external?.settings } : external?.settings);
    const parameters = active?.generationParameters ?? (active ? { model: active.model, size: active.size, quality: active.quality } : m.generationParameters);
    const params = parameters ?? m;
    const operation = m.imageOperation;
    const edit = operation?.request;
    const tool = imageToolOf(node);
    const details: [string, string][] = [];
    function add(name: string, value: unknown) {
        if (value !== undefined && value !== null && value !== "") details.push([name, String(value)]);
    }
    const imageAction = edit?.action === "mask" ? "局部重绘" : edit?.action === "redraw" ? "指令改图" : tool;
    add("操作", imageAction || (m.videoEditOperation && operations[m.videoEditOperation]) || (m.audioExtractSourceNodeId ? "提取音频" : m.videoMergeSourceNodeIds?.length ? "合成视频" : undefined));
    if (external) add("渠道", external.provider === "google-flow" && node.type === CanvasNodeType.Audio ? "Flow Music" : externalProviderLabel[external.provider]);
    const displayName = currentRun?.model === settings?.model && currentRun?.modelLabel;
    add("模型", external ? displayName || (settings?.model ? localCreationModelLabel(settings.model) : "渠道未记录") : params.model);
    if (settings?.firstFrame) add("图片用途", "首帧");
    else if (settings?.referenceResourceId || settings?.referenceNodeId) add("图片用途", "参考图片");
    add("比例", external ? settings?.ratio : params.size);
    add("画幅提示", imageAspectWarning(node));
    add("画质", external ? settings?.resolution : params.vquality || params.quality);
    add("音色", external ? settings?.voice : params.audioVoice);
    add("思考模式", settings?.thinking);
    if (!external && node.type === CanvasNodeType.Audio) {
        add("语速", params.audioSpeed);
        add("音高", params.audioPitch);
        add("音量", params.audioVolume);
        add("音频格式", params.audioFormat);
        add("朗读要求", params.audioInstructions);
    }
    if (!external && node.type === CanvasNodeType.Video) add("生成音频", params.generateAudio);
    const seconds = external ? settings?.durationSeconds : params.seconds;
    if (seconds) add("设定时长", seconds + " 秒");
    if (m.durationMs) add("实际时长", Number((m.durationMs / 1000).toFixed(2)) + " 秒");
    if (m.naturalWidth && m.naturalHeight) add("尺寸", m.naturalWidth + " × " + m.naturalHeight);
    if (m.audioExtractStartMs != null && m.audioExtractEndMs != null) add("范围", m.audioExtractStartMs / 1000 + " – " + m.audioExtractEndMs / 1000 + " 秒");
    if (edit && operation) {
        if (edit.action === "layers") {
            add("图层上限", edit.limit);
            add("输出图层", operation.part + " / " + operation.total);
        }
        if (edit.action === "expand") {
            add("扩展画幅", edit.width + " × " + edit.height);
            add("原图位置", edit.left + ", " + edit.top);
        }
        if (edit.marks.length) add("动点", edit.marks.length);
        if (edit.route?.resolution) add("处理分辨率", edit.route.resolution);
    }
    add("格式", m.mimeType);
    if (m.videoFrameTimeMs != null) add("取帧时间", m.videoFrameTimeMs / 1000 + " 秒");
    const start = m.videoTrimStartMs ?? m.videoSegmentStartMs,
        end = m.videoTrimEndMs ?? m.videoSegmentEndMs;
    if (start != null && end != null) add("剪辑范围", start / 1000 + " – " + end / 1000 + " 秒");
    if (m.videoCrop) add("裁切区域", m.videoCrop.width + " × " + m.videoCrop.height + " (" + m.videoCrop.x + ", " + m.videoCrop.y + ")");
    const prompt = edit
        ? edit.prompt ||
          edit.marks
              .map((mark) => mark.instruction)
              .filter(Boolean)
              .join("\n")
        : active?.prompt || (m.nativeCreation?.request?.prompt && m.nativeCreation.id === external?.runId && m.nativeCreation.request.prompt) || m.prompt || m.composerContent;
    return {
        details,
        parameters: parameters && captureGenerationParameters(parameters),
        external,
        settings,
        active,
        prompt: prompt?.trim() || "",
        tool,
        edit,
        engine: tool ? Object.keys(engines).find((k) => engines[k] === m.model) : undefined,
        sourceId:
            m.generatedFromNodeId ||
            m.audioExtractSourceNodeId ||
            m.videoTrimSourceNodeId ||
            m.videoCropSourceNodeId ||
            m.videoFrameSourceNodeId ||
            m.videoAudioSourceNodeId ||
            m.videoSegmentSourceNodeId ||
            m.videoRetakeSourceNodeId ||
            settings?.referenceNodeId,
    };
}
