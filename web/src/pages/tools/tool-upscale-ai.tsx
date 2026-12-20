import { PRODUCT_NAME } from "@/lib/product-brand";
import { useEffect, useRef, useState } from "react";
import { Button, Select } from "antd";

import { isAIUpscaleTask, isDefinitePreAdmissionClientReject, UPSCALE_OBSERVATION_TIMEOUT_MS } from "@/lib/canvas/canvas-ai-upscale-task";
import { videoFrameFetchCredentials } from "@/lib/canvas/canvas-video-frame";
import { createClientId } from "@/lib/client-id";
import { generationTaskStageLabel } from "@/lib/generation-task-display";
import { normalizeTaskOutcome, taskOutcomeCopy } from "@/lib/task-outcome";
import { scopedStorageKey } from "@/lib/user-scope";
import {
    availableUpscaleModesForMedia,
    createUpscaleTask,
    estimateUpscale,
    getUpscaleCapabilities,
    recoverUpscaleTask,
    type UpscaleCapabilities,
    type UpscaleEstimate,
    type UpscaleMode,
    type UpscaleParams,
} from "@/services/api/media-upscale";
import { ownedResourceIdFromMediaRef, resourceStorageKey, uploadResourceFile } from "@/services/api/resources";
import { runLocalImageTool } from "@/services/api/local-creation";
import { LocalImageUpscale } from "@/components/local-image-upscale";
import { resizeRequest } from "@/lib/canvas/image-edit";
import { offlineEdit } from "@/services/offline-image-edit";
import { readToolSource } from "./read-tool-source";
import { findGenerationTaskByOperation, queryGenerationTask, waitForGenerationTask, type GenerationTask } from "@/services/api/task-center";
import { isActiveCatsTVChannel } from "@/stores/use-config-store";
import { useEffectiveToolConfig } from "@/services/tool-generation/model-policy";
import type { AiToolControlsProps, AiToolRunContext, ToolSource } from "./tools-ai-contract";
import { mediaResultsFromTask } from "./tools-ai-results";

const modeLabels: Record<UpscaleMode, string> = { precision: "保真增强", generative: "细节重建", transparent: "透明背景" };
const pendingStorageKey = () => scopedStorageKey("catstv:tools:upscale:pending");

type PendingUpscale = { operationId: string; taskId?: string };
type QuotedUpscale = { source: ToolSource; estimate: UpscaleEstimate; params: UpscaleParams };

function readPendingUpscale(): PendingUpscale | undefined {
    try {
        const pending = JSON.parse(window.localStorage.getItem(pendingStorageKey()) || "null") as PendingUpscale | null;
        if (pending?.operationId?.startsWith("tools:upscale:")) return pending;
    } catch { /* An absent or invalid receipt is ignored. */ }
}

async function prepareUpscaleResource(source: ToolSource, previewUrl: string, signal: AbortSignal) {
    const owned = source.resourceId || ownedResourceIdFromMediaRef(undefined, source.url);
    if (owned) return owned;
    if (source.kind !== "image" && source.kind !== "video") throw new Error("请选择图片或视频素材。");
    let file: Blob | undefined = source.file;
    if (!file) {
        const url = source.url || previewUrl;
        if (!url) throw new Error("无法读取原素材，请重新选择。");
        const response = await fetch(url, { credentials: videoFrameFetchCredentials(url), signal });
        if (!response.ok) throw new Error(`读取原素材失败（HTTP ${response.status}）`);
        file = await response.blob();
    }
    signal.throwIfAborted();
    return (await uploadResourceFile(file, source.kind, { fileName: source.name }, undefined, signal)).id;
}

export async function upscaleResultFromTask(task: GenerationTask, signal: AbortSignal) {
    if (!isAIUpscaleTask(task)) throw new Error("该任务不是 AI 超分任务。");
    return mediaResultsFromTask(task, task.type === "canvas_video" ? "video" : "image", signal);
}

async function findOriginalUpscale(pending: PendingUpscale, signal: AbortSignal) {
    const task = pending.taskId
        ? await queryGenerationTask(pending.taskId, { signal })
        : await findGenerationTaskByOperation(pending.operationId, "", signal);
    if (!task) throw new Error("原任务回执暂未查到，请稍后查询。");
    if (!isAIUpscaleTask(task)) throw new Error("该任务不是 AI 超分任务。");
    return task;
}

export function ToolUpscaleAi({ source, previewUrl, busy, run, resultTaskId }: AiToolControlsProps & { resultTaskId?: string }) {
    const config = useEffectiveToolConfig();
    const channel = config.channels.find(isActiveCatsTVChannel);
    const channelId = channel?.id;
    const mediaType = source?.kind === "video" ? "video" : "image";
    const [caps, setCaps] = useState<UpscaleCapabilities>();
    const [capsError, setCapsError] = useState("");
    const [catalogRevision, setCatalogRevision] = useState(0);
    const [pending, setPending] = useState(readPendingUpscale);
    const [mode, setMode] = useState<UpscaleMode>("precision");
    const [chosenModel, setChosenModel] = useState<string>();
    const [chosenScale, setChosenScale] = useState(2);
    const [chosenFormat, setChosenFormat] = useState<string>();
    const [quoted, setQuoted] = useState<QuotedUpscale>();
    const [estimating, setEstimating] = useState(false);
    const [estimateError, setEstimateError] = useState("");
    const estimateRequest = useRef<AbortController | undefined>(undefined);
    const preparedSource = useRef<{ source: ToolSource; resourceId: string } | undefined>(undefined);

    useEffect(() => {
        if (!channelId) return;
        const controller = new AbortController();
        setCaps(undefined);
        setCapsError("");
        void getUpscaleCapabilities(controller.signal).then((result) => {
            if (!controller.signal.aborted) setCaps(result);
        }).catch((error: unknown) => {
            if (!controller.signal.aborted) setCapsError(error instanceof Error ? error.message : "读取超分模型失败。");
        });
        return () => controller.abort();
    }, [channelId, catalogRevision]);

    useEffect(() => {
        setEstimating(false);
        setEstimateError("");
        return () => { estimateRequest.current?.abort(); estimateRequest.current = undefined; };
    }, [source]);

    useEffect(() => {
        if (!resultTaskId || pending?.taskId !== resultTaskId) return;
        if (readPendingUpscale()?.operationId === pending.operationId) window.localStorage.removeItem(pendingStorageKey());
        setPending(undefined);
    }, [pending, resultTaskId]);

    const modes = availableUpscaleModesForMedia(caps, mediaType).filter(item => item.modelOptions?.length || item.models.length);
    const capability = modes.find(item => item.mode === mode) || modes[0];
    const models = capability?.modelOptions?.length ? capability.modelOptions : capability?.models.map(id => ({ id, label: id }));
    const model = models?.find(item => item.id === chosenModel)?.id || models?.[0]?.id;
    const scales = capability?.scales || [];
    const scale = capability?.fixedScale ?? (scales.includes(chosenScale) ? chosenScale : scales[0]);
    const formats = capability?.outputFormats || [];
    const format = mediaType === "image" ? (chosenFormat && formats.includes(chosenFormat) ? chosenFormat : formats[0]) : undefined;
    const quote = quoted?.source === source && quoted?.params.channelId === channelId && quoted?.params.model === model
        && quoted?.params.scale === scale && quoted?.params.mode === capability?.mode && quoted?.params.outputFormat === format ? quoted : undefined;
    const controlsDisabled = busy || estimating;

    const requestEstimate = async () => {
        if (!source || !channelId || !capability || !model || !scale || estimateRequest.current) return;
        const controller = new AbortController();
        estimateRequest.current = controller;
        setEstimating(true);
        setEstimateError("");
        setQuoted(undefined);
        try {
            const resourceId = preparedSource.current?.source === source ? preparedSource.current.resourceId : await prepareUpscaleResource(source, previewUrl, controller.signal);
            controller.signal.throwIfAborted();
            preparedSource.current = { source, resourceId };
            const params = { resourceId, channelId, mode: capability.mode, model, scale, outputFormat: format };
            const estimate = await estimateUpscale(params, controller.signal);
            if (!controller.signal.aborted) setQuoted({ source, params, estimate });
        } catch (error) {
            if (!controller.signal.aborted) setEstimateError(error instanceof Error ? error.message : "无法获取超分费用。");
        } finally {
            if (estimateRequest.current === controller) {
                estimateRequest.current = undefined;
                setEstimating(false);
            }
        }
    };

    const finishPending = (operationId: string) => {
        if (readPendingUpscale()?.operationId === operationId) window.localStorage.removeItem(pendingStorageKey());
        setPending(current => current?.operationId === operationId ? undefined : current);
    };

    const observe = async (task: GenerationTask, attempt: PendingUpscale, context: AiToolRunContext, resume = false) => {
        context.signal.throwIfAborted();
        const receipt = { ...attempt, taskId: task.id };
        if (readPendingUpscale()?.operationId === attempt.operationId) window.localStorage.setItem(pendingStorageKey(), JSON.stringify(receipt));
        setPending(receipt);
        context.trackTask(task.id);
        const paused = new AbortController();
        let latest = task;
        try {
            if (resume && normalizeTaskOutcome(task.outcome)?.phase === "retrievable") {
                latest = await recoverUpscaleTask(task.id, context.signal);
            }
            const completed = await waitForGenerationTask(task.id, {
                initialTask: latest,
                signal: AbortSignal.any([context.signal, paused.signal]),
                timeoutMs: UPSCALE_OBSERVATION_TIMEOUT_MS,
                onTaskUpdate: update => {
                    latest = update;
                    context.report(generationTaskStageLabel(update));
                    const phase = normalizeTaskOutcome(update.outcome)?.phase;
                    if (phase === "retrievable" && (update.status === "failed" || update.status === "cancelled")) paused.abort();
                },
            });
            const results = await upscaleResultFromTask(completed, context.signal);
            context.signal.throwIfAborted();
            finishPending(attempt.operationId);
            return results;
        } catch (error) {
            context.signal.throwIfAborted();
            const outcome = normalizeTaskOutcome(latest.outcome);
            if (outcome?.phase === "failed" && outcome.regenerate !== "blocked") finishPending(attempt.operationId);
            if (paused.signal.aborted && outcome) throw new Error(latest.error || taskOutcomeCopy(outcome).message);
            throw error;
        }
    };

    const confirm = (approved: QuotedUpscale) => run(async context => {
        const existing = readPendingUpscale();
        if (existing) {
            setPending(existing);
            throw new Error("请先取回原超分任务。");
        }
        const attempt = { operationId: `tools:upscale:${createClientId()}` };
        context.signal.throwIfAborted();
        // Keep the operation ID before POST so a lost response can only lead back to this task.
        window.localStorage.setItem(pendingStorageKey(), JSON.stringify(attempt));
        setPending(attempt);
        setQuoted(undefined);
        context.report("正在提交超分…");
        let task: GenerationTask;
        try {
            task = await createUpscaleTask({ ...approved.params, clientOperationId: attempt.operationId }, context.signal);
        } catch (error) {
            context.signal.throwIfAborted();
            if (isDefinitePreAdmissionClientReject(error)) {
                finishPending(attempt.operationId);
                throw error;
            }
            task = await findOriginalUpscale(attempt, context.signal);
        }
        return observe(task, attempt, context);
    });

    const recover = (attempt: PendingUpscale) => run(async context => {
        context.report("正在查询原超分任务…");
        const task = await findOriginalUpscale(attempt, context.signal);
        return observe(task, attempt, context, true);
    });

    if (pending) return <div className="tools-number-field">
        <p role="status">超分任务已提交或正在确认回执。</p>
        <Button type="primary" loading={busy} onClick={() => recover(pending)}>取回原任务</Button>
    </div>;

    const local = source?.kind === "image" && !quote ? <LocalImageUpscale busy={controlsDisabled} run={engine => run(async ({ signal, report }) => {
        const id = source.resourceId || ownedResourceIdFromMediaRef(source.storageKey, source.url);
        const file = source.file || await readToolSource({ ...source, kind: "image" }, id ? resourceStorageKey(id) : source.storageKey || "", signal);
        signal.throwIfAborted();
        const request = resizeRequest(engine, source.width ?? 0, source.height ?? 0);
        report(engine === "realesrgan" ? "正在本机进行 2× AI 超分…" : "正在本机放大…");
        const output = engine === "realesrgan" ? (await runLocalImageTool(file, request, signal)).images[0]
            : (await offlineEdit(file, request, signal))[0].blob;
        return [{ file: new File([output], source.name.replace(/\.[^.]*$/, "") + "-2x.png", { type: "image/png" }), kind: "image" }];
    })} /> : null;
    if (!channelId) return <>{local}<p role="status">{local ? "本机处理不消耗积分。" : source ? "视频超分需要先在「API 接入」连接云端服务。" : "请选择图片进行本机放大。视频超分需连接云端服务。"}</p></>;
    if (capsError) return <div className="tools-number-field">
        {local}
        <p className="tools-error" role="alert">{capsError}</p>
        <Button disabled={busy} onClick={() => setCatalogRevision(value => value + 1)}>重新加载模型</Button>
    </div>;
    if (!caps) return <>{local}<p role="status">正在读取超分模型…</p></>;
    if (!capability) return <div className="tools-number-field">
        {local}
        <p role="status">暂无可用的{mediaType === "video" ? "视频" : "图片"}超分模型。</p>
        <Button disabled={busy} onClick={() => setCatalogRevision(value => value + 1)}>重新加载模型</Button>
    </div>;

    return <>
        {local}
        <div className="tools-number-field">
            <span>增强模式</span>
            <Select aria-label="增强模式" value={capability.mode} disabled={controlsDisabled} options={modes.map(item => ({ value: item.mode, label: modeLabels[item.mode] }))} onChange={value => { setMode(value); setQuoted(undefined); }} />
        </div>
        <div className="tools-number-field">
            <span>模型</span>
            <Select aria-label="超分模型" value={model} disabled={controlsDisabled} options={models?.map(item => ({ value: item.id, label: item.label }))} onChange={value => { setChosenModel(value); setQuoted(undefined); }} />
        </div>
        <div className="tools-field-pair">
            <div className="tools-number-field">
                <span>放大倍率</span>
                <Select aria-label="放大倍率" value={scale} disabled={controlsDisabled || Boolean(capability.fixedScale)} options={(capability.fixedScale ? [capability.fixedScale] : scales).map(value => ({ value, label: `${value}×` }))} onChange={value => { setChosenScale(value); setQuoted(undefined); }} />
            </div>
            {mediaType === "image" && formats.length ? <div className="tools-number-field">
                <span>输出格式</span>
                <Select aria-label="输出格式" value={format} disabled={controlsDisabled} options={formats.map(value => ({ value, label: value.toUpperCase() }))} onChange={value => { setChosenFormat(value); setQuoted(undefined); }} />
            </div> : null}
        </div>
        {capability.mode === "generative" ? <p>细节重建可能改变纹理与面部细节。</p> : null}
        {estimateError ? <p className="tools-error" role="alert">{estimateError}</p> : null}
        {quote ? <>
            <div className="tools-number-field" role="status">
                <span>输出 {quote.estimate.output.width} × {quote.estimate.output.height} 像素</span>
                <strong>先扣 ¥{quote.estimate.reservation.toFixed(2)}</strong>
                <small>账单核对后按实际费用结算，多扣的退回。素材由 {PRODUCT_NAME} 官方算力处理。</small>
            </div>
            <Button type="primary" disabled={controlsDisabled} onClick={() => confirm(quote)}>确认超分</Button>
        </> : <Button type="primary" disabled={busy || !source || !model || !scale} loading={estimating} onClick={() => void requestEstimate()}>获取费用</Button>}
    </>;
}
