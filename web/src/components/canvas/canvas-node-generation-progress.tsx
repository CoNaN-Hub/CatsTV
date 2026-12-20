import { useEffect, useRef, useState, type RefObject } from "react";
import { AlertCircle, Clock3, FileText, LoaderCircle, Square } from "lucide-react";
import { isNativeCanvasCreationActive, nativeCreationStage } from "@/lib/canvas/canvas-node-task-state";
import { nativeOutputSummary } from "@/lib/canvas/native-model-settings";
import type { CanvasTheme } from "@/lib/canvas-theme";
import { externalProviderLabel, localCreationModelLabel } from "@/lib/creation-channels";
import { generationDeliveryProgressView, generationTaskFetchingResult } from "@/lib/generation-delivery-progress";
import { formatGenerationElapsed, generationProgressDisplay, generationTaskShowsProgress, isGenerationTaskSubmissionUncertain, trackGenerationProgressChange, type GenerationProgressRecord } from "@/lib/generation-task-display";
import { operationProgressView, type OperationProgress } from "@/lib/operation-progress";
import type { GenerationTask } from "@/services/api/task-center";
import { useCanvasBehaviorStore } from "@/stores/canvas/use-canvas-behavior-store";
import { useGenerationDeliveryProgress } from "@/stores/use-generation-delivery-progress";
import { useGenerationTaskTelemetry } from "@/stores/use-generation-task-telemetry";
import { CanvasNodeType, type CanvasNativeCreationRun, type CanvasNodeData } from "@/types/canvas";
import { useCanvasNodeActions } from "./canvas-node-action-context";
import "./canvas-node-generation-progress.css";

type Props = {
    node: CanvasNodeData;
    theme: CanvasTheme;
    operation?: OperationProgress;
    onOpenTaskDetails?: (node: CanvasNodeData) => void;
    onCancelTask?: (node: CanvasNodeData) => void;
};

export function CanvasNodeGenerationProgress({ node, theme, operation, onOpenTaskDetails, onCancelTask }: Props) {
    const rootRef = useRef<HTMLDivElement>(null);
    const showTimer = useCanvasBehaviorStore((state) => state.settings.nodeTimer);
    const animate = useCanvasBehaviorStore((state) => state.settings.nodeAnimation);
    const taskId = node.metadata?.taskId;
    const liveTelemetry = useGenerationTaskTelemetry(state => taskId ? state.byTask[taskId] : undefined);
    // Before task creation, old task controls must not act on a previous result.
    const hasTaskIdentity = operation ? Boolean(operation.target?.taskId) : Boolean(taskId) || node.metadata?.fixture === "libtv-generating";
    const canCancelLocalLoading = !operation && !taskId && Boolean(onCancelTask) && node.metadata?.status === "loading";
    const displayTask = {
        status: ((hasTaskIdentity ? (liveTelemetry?.status ?? node.metadata?.taskStatus) : undefined) || "running") as GenerationTask["status"],
        stage: liveTelemetry?.stage ?? node.metadata?.taskStage,
        officialStatus: liveTelemetry?.officialStatus ?? node.metadata?.taskOfficialStatus,
    };
    const terminalLabel = !operation ? (
        displayTask.status === "cancelled" ? "已取消" :
        displayTask.status === "failed" || displayTask.status === "text_replay" ? "生成失败" : undefined
    ) : undefined;
    const now = useSecondTick(!terminalLabel && (hasTaskIdentity || Boolean(operation) || canCancelLocalLoading), rootRef);
    const createdAt = operation?.startedAt ?? new Date(node.metadata?.taskCreatedAt || "").getTime();
    const elapsed = Number.isFinite(createdAt) ? `已用 ${formatGenerationElapsed(now - createdAt)}` : "刚刚开始";
    const rawProgress = liveTelemetry?.progress ?? node.metadata?.taskProgress;
    const progress = generationTaskShowsProgress(displayTask) && (Boolean(taskId) || node.metadata?.fixture === "libtv-generating") && typeof rawProgress === "number" ? Math.max(0, Math.min(100, Math.round(rawProgress))) : null;
    const record = progress !== null ? rememberProgressChange(taskId || node.id, progress, now) : undefined;
    const generation = generationProgressDisplay({ status: displayTask.status, progress, progressChangedAt: record?.changedAt, now, isVideo: node.type === CanvasNodeType.Video });
    const deliveryProgress = useGenerationDeliveryProgress(state => taskId ? state.byTask[taskId] : undefined);
    const delivery = deliveryProgress ? generationDeliveryProgressView(deliveryProgress, now) : undefined;
    const fetching = generationTaskFetchingResult(displayTask, Boolean(deliveryProgress));
    const pendingStage = ["正在准备生成任务", "正在准备参考素材", "正在提交生成任务"].includes(displayTask.stage || "")
        ? displayTask.stage : node.metadata?.generationSubmissionState === "submitting" ? "正在提交生成任务" : undefined;
    const queued = displayTask.status === "queued";
    const fileMetrics = operation ? operationProgressView(operation, now) : undefined;
    const metrics = fileMetrics || delivery;
    const uncertain = !operation && !terminalLabel && (
        node.metadata?.generationSubmissionState === "unknown" || isGenerationTaskSubmissionUncertain(displayTask)
    );
    const title = operation?.detail || terminalLabel || (uncertain ? "提交结果待确认" : delivery?.title) ||
        (fetching ? "正在取回结果" : queued ? "排队中" : pendingStage || "生成中");
    const showProgress = !terminalLabel && !uncertain;
    const waiting = Boolean(metrics || fetching || queued || pendingStage);
    const percent = showProgress ? (metrics ? metrics.percent : waiting ? null : generation.percent) : null;
    const bar = showProgress ? (waiting ? (percent === null ? "indeterminate" : "determinate") : generation.bar) : "none";
    const timing = showProgress && showTimer ? metrics?.timing || (!fetching ? elapsed : "") : "";
    const controls = hasTaskIdentity && (!operation || displayTask.status !== "succeeded");
    const rendering = displayTask.status === "running" && !operation && !waiting && !uncertain;

    return <div ref={rootRef} data-canvas-generation-progress data-generation-feedback={rendering ? "rendering" : undefined} role="status" aria-label={title} className="canvas-node-generation-surface flex h-full w-full flex-col items-center justify-center gap-3 px-5 text-center" style={{ background: theme.node.fill, color: theme.node.activeStroke }}>
        {rendering && animate ? <GenerationMark type={node.type} />
            : displayTask.status === "cancelled" && terminalLabel ? <Square className="size-8" aria-hidden="true" />
            : uncertain || terminalLabel ? <AlertCircle className="size-8" aria-hidden="true" />
            : !animate ? <Clock3 className="size-8" aria-hidden="true" />
            : <div className="size-10 animate-spin rounded-full border-2 motion-reduce:animate-none" style={{ borderColor: theme.node.stroke, borderTopColor: theme.node.activeStroke }} aria-hidden="true" />}
        <span className="max-w-full text-xs font-semibold leading-5 break-words">{title}</span>
        {hasTaskIdentity || operation || canCancelLocalLoading ? <div className="flex w-full max-w-[260px] flex-col items-center gap-2">
            {percent !== null ? <span className="text-[var(--fs-label)] font-medium tabular-nums" style={{ color: theme.node.text }}>{percent}%</span> : null}
            {bar !== "none" ? <div role="progressbar" aria-label={title} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined} className="h-1.5 w-full overflow-hidden rounded-full" style={{ background: theme.node.stroke }}>
                <div className={bar === "indeterminate" && animate ? "canvas-node-progress-indeterminate h-full rounded-full" : "h-full rounded-full transition-[width]"} style={{ width: percent === null ? (animate ? undefined : "24%") : `${percent}%`, background: theme.node.activeStroke }} />
            </div> : null}
            {showProgress && metrics?.size ? <span className="whitespace-nowrap text-xs tabular-nums" style={{ color: theme.node.text }}>{metrics.size}</span> : null}
            {showProgress && (metrics?.speed || fileMetrics?.count) ? <div className="flex max-w-full flex-wrap justify-center gap-x-3 gap-y-1 text-[var(--fs-tiny)] tabular-nums" style={{ color: theme.node.muted }}>
                {metrics?.speed ? <span className="whitespace-nowrap">{metrics.speed}</span> : null}
                {fileMetrics?.count ? <span className="whitespace-nowrap">{fileMetrics.count}</span> : null}
            </div> : null}
            {timing ? <span className="whitespace-nowrap text-[var(--fs-tiny)] tabular-nums" style={{ color: theme.node.muted }}>{timing.startsWith("已用") ? <Clock3 className="mr-1 inline size-3 align-[-2px]" /> : null}{timing}</span> : null}
            {controls || canCancelLocalLoading ? <div className="mt-0.5 flex items-center gap-1.5">
                {controls ? <button type="button" className="inline-flex h-7 items-center gap-1 rounded-[var(--r-sm)] px-2 text-[var(--fs-tiny)] font-medium" style={{ background: theme.toolbar.itemHover, color: theme.node.text }} onMouseDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); onOpenTaskDetails?.(node); }}><FileText className="size-3" />详情</button> : null}
                {onCancelTask && (canCancelLocalLoading || (controls && ["queued", "running", "succeeded"].includes(displayTask.status))) ? <button type="button" className="inline-flex h-7 items-center gap-1 rounded-[var(--r-sm)] px-2 text-[var(--fs-tiny)] font-medium" style={{ background: theme.toolbar.itemHover, color: theme.node.muted }} onMouseDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); onCancelTask(node); }} aria-label={controls && displayTask.status === "succeeded" ? "停止取回结果" : "取消生成任务"}><Square className="size-3" />{controls && displayTask.status === "succeeded" ? "停止取回" : "取消"}</button> : null}
            </div> : null}
        </div> : null}
    </div>;
}

export function NativeCreationElapsed({ run }: { run: CanvasNativeCreationRun }) {
    const ref = useRef<HTMLSpanElement>(null);
    const showTimer = useCanvasBehaviorStore(state => state.settings.nodeTimer);
    const timed = showTimer && !run.needsConfirmation && isNativeCanvasCreationActive(run) && Number.isFinite(run.startedAt);
    const now = useSecondTick(timed, ref);
    if (!timed) return null;
    return <span ref={ref} aria-hidden="true" className="shrink-0 whitespace-nowrap font-normal tabular-nums">
        {" "}已用 {formatGenerationElapsed(now - run.startedAt!)}
    </span>;
}

// 本机渠道没有任务中心的百分比、取消和详情接口，不能复用上一轮任务的遥测或操作。
export function CanvasNativeNodeProgress({ node, theme, run, compact, readOnly }: Pick<Props, "node" | "theme"> & {
    run: CanvasNativeCreationRun; compact: boolean; readOnly?: boolean;
}) {
    const { editGenerationInput, canEditGenerationInput } = useCanvasNodeActions();
    const animate = useCanvasBehaviorStore(state => state.settings.nodeAnimation);
    const active = !run.needsConfirmation && isNativeCanvasCreationActive(run);
    const provider = run.provider === "google-flow" && run.kind === "audio" ? "Flow Music" : externalProviderLabel[run.provider];
    const title = `${provider} · ${nativeCreationStage(run)}`;
    const model = run.model || run.request?.model;
    const modelName = run.modelLabel || (model && localCreationModelLabel(model));
    const format = nativeOutputSummary(run);
    const detail = [modelName, format, run.detail].filter(Boolean).join(" · ");
    const editable = !active && !readOnly && !node.metadata?.locked && editGenerationInput && canEditGenerationInput?.(node);
    const iconSize = compact ? "size-3.5 shrink-0" : "size-6 shrink-0";
    return <div role="status" aria-label={title} title={detail}
        data-canvas-generation-progress data-native-creation-state={run.state} data-generation-feedback={active ? "rendering" : undefined}
        className={compact
            ? "absolute top-2 z-[var(--node-z-overlay)] flex max-w-[calc(100%-16px)] flex-col items-center gap-0.5 rounded-[var(--r-md)] px-2 py-1 text-center"
            : "canvas-node-generation-surface flex h-full w-full flex-col items-center justify-center gap-1.5 overflow-hidden px-3 text-center"}
        style={{ background: compact ? theme.toolbar.panel : theme.node.fill, color: theme.node.activeStroke }}>
        {active && animate && !compact && <GenerationMark type={node.type} />}
        <div className="flex max-w-full items-center gap-1.5 text-xs font-semibold">
            {!active ? <AlertCircle className={iconSize} aria-hidden="true" />
                : !animate ? <Clock3 className={iconSize} aria-hidden="true" />
                : compact ? <LoaderCircle className={`${iconSize} animate-spin motion-reduce:animate-none`} aria-hidden="true" /> : null}
            <span className="truncate">{title}</span>
            {active && <span className="shrink-0 text-[var(--fs-tiny)] empty:hidden" style={{ color: theme.node.muted }}><NativeCreationElapsed run={run} /></span>}
        </div>
        {(modelName || format) && <div className="flex max-w-full items-center gap-1 text-[var(--fs-tiny)]" style={{ color: theme.node.muted }}>
            {modelName && <span className="truncate">{modelName}</span>}
            {format && <span className="shrink-0">{modelName && "· "}{format}</span>}
        </div>}
        {run.detail && <span className="line-clamp-2 max-w-full break-all text-[var(--fs-tiny)]" style={{ color: theme.node.muted }}>{run.detail}</span>}
        {editable && <button type="button" data-canvas-no-drag className="rounded-[var(--r-sm)] px-2 py-1 text-xs"
            style={{ background: theme.toolbar.itemHover, color: theme.node.text }}
            onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
            onClick={event => { event.stopPropagation(); editGenerationInput(node); }}>查看任务</button>}
    </div>;
}

function GenerationMark({ type }: { type: CanvasNodeData["type"] }) {
    if (type === CanvasNodeType.Image) return <span data-generation-scene="image" aria-hidden="true">
        <span className="canvas-generation-image-tiles">{Array.from({ length: 12 }, (_, index) => <i key={index} />)}</span>
        <span className="canvas-generation-exposure" />
    </span>;
    if (type === CanvasNodeType.Video) return <span data-generation-scene="video" aria-hidden="true">
        <span className="canvas-generation-film">{Array.from({ length: 8 }, (_, index) => <i key={index} />)}</span>
        <span className="canvas-generation-playhead" />
    </span>;
    if (type === CanvasNodeType.Audio) return <span data-generation-scene="audio" aria-hidden="true">
        <span className="canvas-generation-wave">{Array.from({ length: 21 }, (_, index) => <i key={index} />)}</span>
    </span>;
    return <span data-generation-scene="text" aria-hidden="true"><i /><i /><i /><i /></span>;
}

function useSecondTick(active: boolean, rootRef: RefObject<HTMLElement | null>) {
    const [, setTick] = useState(0);
    useEffect(() => {
        if (!active) return;
        const viewport = rootRef.current?.closest<HTMLElement>("[data-canvas-viewport]");
        // The camera already transforms the card. Avoid invalidating its text
        // surface mid-gesture; the next tick uses wall time, so none is lost.
        const timer = window.setInterval(() => {
            if (viewport?.dataset.canvasViewportInteracting === "true" || viewport?.dataset.canvasNodeDragging === "true") return;
            setTick(value => value + 1);
        }, 1000);
        return () => window.clearInterval(timer);
    }, [active, rootRef]);
    return Date.now();
}

const progressChangeByTask = new Map<string, GenerationProgressRecord>();
function rememberProgressChange(key: string, progress: number, now: number) {
    const previous = progressChangeByTask.get(key);
    const next = trackGenerationProgressChange(previous, progress, now);
    if (next !== previous) {
        progressChangeByTask.delete(key);
        progressChangeByTask.set(key, next);
        if (progressChangeByTask.size > 200) {
            const oldest = progressChangeByTask.keys().next().value;
            if (oldest !== undefined) progressChangeByTask.delete(oldest);
        }
    }
    return next;
}
