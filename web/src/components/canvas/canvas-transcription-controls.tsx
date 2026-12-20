import { LocalToolInstall } from "@/components/local-tool-install";
import { CanvasCatalogModelPicker } from "@/components/canvas/canvas-catalog-model-picker";
import { useEffect, useRef, useState } from "react";
import { Button } from "antd";
import { useTranscriptionModelPicker } from "@/hooks/use-transcription-model-picker";
import { uploadResourceFile } from "@/services/api/resources";
import { getLocalMediaBlob } from "@/services/local-media-repository";
import {
    attachLocalExecutorResult,
    beginLocalExecutorSession,
    isLocalExecutorSessionStop,
    localExecutorFrozenInputKey,
    localExecutorIntentAfterError,
    localExecutorIntentAfterSubmit,
    nextLocalExecutorClientOperationId,
    runOwnedTimelineTranscription,
    type LocalExecutorIntentState,
} from "@/lib/plugins/builtin/editor/local-executor-session";
import type { SrtEntry } from "@/types/timeline";

export function CanvasTranscriptionControls({
    projectId,
    nodeId,
    resourceId,
    localMedia,
    disabled,
    onResult,
    onRunningChange,
}: {
    projectId: string;
    nodeId: string;
    resourceId: string | null;
    localMedia?: { storageKey: string; kind: "audio" | "video"; durationMs?: number };
    disabled: boolean;
    onResult: (entries: SrtEntry[]) => void;
    onRunningChange: (running: boolean) => void;
}) {
    const { picker, modelRequest, loading, status: catalogStatus, refresh, unavailable, offerInstall } = useTranscriptionModelPicker();
    const [status, setStatus] = useState("");
    const [running, setRunning] = useState(false);
    const controllerRef = useRef<AbortController | null>(null);
    const stagedResource = useRef<string>(undefined);
    const intentRef = useRef<LocalExecutorIntentState | null>(null);
    const busyRef = useRef(false);
    const mountedRef = useRef(true);
    const projectRef = useRef(projectId);
    const resultRef = useRef(onResult);
    projectRef.current = projectId;
    resultRef.current = onResult;
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            controllerRef.current?.abort();
            onRunningChange(false);
        };
    }, [onRunningChange]);

    const canTranscribe = Boolean(resourceId || localMedia);
    const transcribe = async () => {
        if (!canTranscribe || busyRef.current || unavailable) return;
        busyRef.current = true;
        setRunning(true);
        onRunningChange(true);
        const controller = new AbortController();
        controllerRef.current = controller;
        const session = beginLocalExecutorSession(projectId, { controller, getLiveProjectId: () => projectRef.current });
        let intent: LocalExecutorIntentState | undefined;
        try {
            let sourceId = resourceId || stagedResource.current;
            if (!sourceId && localMedia) {
                setStatus("正在准备本机转写素材…");
                const blob = await getLocalMediaBlob(localMedia.storageKey);
                controller.signal.throwIfAborted();
                if (!blob) throw new Error("无法读取本机的原始音视频素材。");
                const resource = await uploadResourceFile(blob, localMedia.kind, {
                    idempotencyKey: `canvas-transcription:${localMedia.storageKey}`,
                    durationMs: localMedia.durationMs,
                }, undefined, controller.signal);
                controller.signal.throwIfAborted();
                sourceId = resource.id;
                stagedResource.current = sourceId;
            }
            if (!sourceId) throw new Error("找不到可转写的原始素材。");
            setStatus("排队中…");
            const frozenInputKey = localExecutorFrozenInputKey([projectId, nodeId, sourceId, modelRequest.model ?? "", modelRequest.localModel ?? ""]);
            const clientOperationId = nextLocalExecutorClientOperationId(intentRef.current, frozenInputKey);
            const submission = { clientOperationId, frozenInputKey };
            intent = submission;
            intentRef.current = submission;
            const { task, result } = await runOwnedTimelineTranscription({
                session,
                resourceId: sourceId,
                projectId,
                ...modelRequest,
                clientOperationId,
                onCreated: (task) => {
                    intentRef.current = localExecutorIntentAfterSubmit(clientOperationId, task, submission);
                },
                onTaskUpdate: (task) => {
                    if (mountedRef.current) setStatus(task.stage || "正在转写…");
                },
            });
            intentRef.current = localExecutorIntentAfterSubmit(clientOperationId, task, submission);
            await attachLocalExecutorResult(session, () => {
                const entries = result.segments.filter((segment) => segment.text.trim() && segment.endMs > segment.startMs).map((segment, index) => ({ ...segment, index: index + 1 }));
                if (!entries.length) {
                    setStatus("没有识别出可用字幕");
                    return;
                }
                resultRef.current(entries);
                setStatus(`已识别 ${entries.length} 条字幕，可编辑后保存或导出 SRT`);
            });
        } catch (error) {
            if (intent) intentRef.current = localExecutorIntentAfterError(intentRef.current || intent, error);
            if (mountedRef.current && !isLocalExecutorSessionStop(error)) setStatus(error instanceof Error ? error.message : "转写失败");
        } finally {
            busyRef.current = false;
            if (mountedRef.current) {
                setRunning(false);
                onRunningChange(false);
            }
        }
    };

    return (
        <div className="media-editor-transcription flex flex-col gap-2" style={{ borderColor: "var(--workspace-border)" }}>
            <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-[200px] flex-1"><CanvasCatalogModelPicker {...picker} disabled={disabled || loading} /></div>
                <Button size="small" disabled={disabled} loading={loading} onClick={() => { setStatus(""); void refresh(); }}>
                    刷新转写模型
                </Button>
                <Button size="small" disabled={disabled || !canTranscribe || loading || !!unavailable} loading={running} onClick={() => void transcribe()}>
                    自动转写字幕
                </Button>
            </div>
            {offerInstall && <LocalToolInstall id="whisper" disabled={disabled} />}
            <p className="text-xs text-[var(--editor-muted)]">
                {unavailable || (!canTranscribe
                    ? "素材上传完成后即可自动转写。"
                    : modelRequest.model
                        ? "音频会上传至云端并按模型计费，转写将替换当前草稿。"
                        : "使用所选 Whisper 模型在本机转写，结果会替换当前字幕草稿。")}
            </p>
            {status && (
                <p role="status" className="text-xs">
                    {status}
                </p>
            )}
            {!status && catalogStatus && <p role={catalogStatus.error ? "alert" : "status"} className="text-xs">{catalogStatus.message}</p>}
            {running && <p className="text-xs text-[var(--editor-muted)]">关闭窗口后，转写任务仍会继续，可在任务中心查看。</p>}
        </div>
    );
}
