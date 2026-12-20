import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { App } from "antd";
import { useQueryClient } from "@tanstack/react-query";
import { localCreationStatusKey } from "@/hooks/use-local-creation-status";
import { isLocalMediaCLI, localCreationModelLabel, webCreationProviders } from "@/lib/creation-channels";
import { isCanvasNodeGenerating, isNativeCanvasCreationActive } from "@/lib/canvas/canvas-node-task-state";
import { fitNativeMediaPlaceholder } from "@/lib/canvas/canvas-node-size";
import { mediaConversionSourceFingerprint } from "@/lib/canvas/media-conversion-fingerprint";
import { createClientId } from "@/lib/client-id";
import { canReadLocalReceipt, canRecoverLocalCreation, confirmLocalCreation, getLocalCreation, localCreationReadDelay, localCreationReadRetry, retrieveLocalCreation, submitLocalCreation, type LocalCreationJob, type LocalCreationStatus } from "@/services/api/local-creation";
import { ApiError } from "@/services/api/request";
import { getResource } from "@/services/api/resources";
import { persistCanvasDocument } from "@/services/local-workspace-repository";
import { CanvasNodeType, type CanvasCreationSettings, type CanvasNativeCreationRun, type CanvasNodeData } from "@/types/canvas";
import { recoverShots, withShotHistory } from "./shot-history";
import { bindNativeNodeMedia, bindNativeNodeText, matchesNativeJob } from "./canvas-native-node-media";
import { useCanvasOwnerLifetime } from "./canvas-owner-epoch";
import { notifyNativeImageReceipt } from "./assistant-live-native";

export type CanvasNativeNodeRequest = Required<Pick<CanvasNativeCreationRun, "provider" | "kind" | "request">> & CanvasCreationSettings & Pick<CanvasNativeCreationRun, "modelLabel" | "assistantTurnId">;

type Options = {
    canvasId: string;
    enabled: boolean;
    nodesRef: { current: CanvasNodeData[] };
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
};

function withNativeRun(node: CanvasNodeData, run: CanvasNativeCreationRun) {
    return fitNativeMediaPlaceholder({ ...node, metadata: { ...node.metadata, nativeCreation: run } });
}

export function useCanvasNativeNodeGeneration({ canvasId, enabled, nodesRef, setNodes }: Options) {
    const { message } = App.useApp();
    const queryClient = useQueryClient();
    const { lifetime } = useCanvasOwnerLifetime(canvasId);
    const live = useRef({ canvasId, enabled });
    live.current = { canvasId, enabled };
    const operations = useRef(new Set<string>());
    // A persisted run can come from a version that stopped polling after a
    // single timeout. Probe it once on open, then respect this session's backoff.
    const reads = useRef(new Map<string, { after: number; failures: number }>());
    const wakeAt = useRef<((time: number) => void) | null>(null);

    const updateRun = useCallback((nodeId: string, runId: string, update: (node: CanvasNodeData) => CanvasNodeData) => {
        setNodes(nodes => nodes.map(node => node.id === nodeId && node.metadata?.nativeCreation?.id === runId ? update(node) : node));
    }, [setNodes]);

    const observe = useCallback(async (nodeId: string, run: CanvasNativeCreationRun, action: "read" | "resume" | "submit" | "confirm", signal?: AbortSignal, allowResubmit = false) => {
        const owner = lifetime.capture(canvasId);
        const current = () => live.current.enabled && !signal?.aborted && lifetime.matches(owner, live.current.canvasId)
            && nodesRef.current.some(node => node.id === nodeId && node.metadata?.nativeCreation?.id === run.id);
        if (!current() || operations.current.has(run.id)) return;
        operations.current.add(run.id);
        const record = (next: CanvasNativeCreationRun) => {
            if (current()) updateRun(nodeId, run.id, node => withNativeRun(node, next));
        };
        const send = () => {
            if (!run.request) throw new Error("没有可以重试的请求。");
            const { model, ratio, resolution, durationSeconds, modelParams, thinking, voice, firstFrame, referenceNodeId, referenceResourceId, kind } = run;
            return submitLocalCreation(canvasId, run.provider, run.id, { model, ratio, resolution, durationSeconds, modelParams, thinking, voice, firstFrame, referenceNodeId, referenceResourceId, ...run.request, kind });
        };
        let accepted = run;
        try {
            let job: LocalCreationJob;
            let waitStarted: number | undefined;
            if (action === "submit") {
                // Keep the same admission ID after a lost response or a reload.
                job = await send();
            } else if (action === "confirm") {
                if (run.confirmationCredits === undefined) return;
                job = await confirmLocalCreation(canvasId, run.id, run.confirmationCredits);
            } else {
                try {
                    if (action === "read" && run.state === "running") waitStarted = Date.now();
                    job = await getLocalCreation(canvasId, run.id, signal, waitStarted !== undefined);
                } catch (error) {
                    if (action !== "resume" || !current() || !allowResubmit || !run.request || !(error instanceof ApiError && error.status === 404)) throw error;
                    if (Object.hasOwn(webCreationProviders, run.provider)) throw new Error("找不到原网页任务，已停止取回，未重新提交。");
                    job = await send();
                }
            }
            if (!current()) return;
            if (!matchesNativeJob(run, job)) throw new Error("原任务与当前节点不匹配，已停止取回。");
            // A receipt rules out re-submission even if fetching the result fails.
            accepted = { ...run, ...job.settings, request: undefined };
            notifyNativeImageReceipt(canvasId, run);
            if (canReadLocalReceipt(job) || (action === "resume" && canRecoverLocalCreation(job))) {
                job = await retrieveLocalCreation(canvasId, run.id, signal);
                waitStarted = undefined;
            }
            if (!current()) return;
            if (!matchesNativeJob(run, job)) throw new Error("原任务与当前节点不匹配，已停止取回。");
            const next = { ...accepted, ...job.settings, state: job.state, detail: job.detail, needsConfirmation: undefined,
                localQueue: job.localQueue,
                confirmationCredits: job.confirmationCredits,
                canRetrieve: Boolean(job.providerJobId || job.canRetryMedia) && job.state !== "completed" };
            if ((job.state === "completed" || job.state === "failed") && isLocalMediaCLI(job.provider)) {
                // Refresh on settlement even when the editor closed mid-run.
                void queryClient.invalidateQueries({ queryKey: localCreationStatusKey(job.provider) });
            }
            if (job.state !== "completed") {
                // nextQueryAt is the broker's earliest safe receipt lookup. A
                // retrieve starts an asynchronous local download. The local
                // read wakes on completion, without a second provider query.
                if (job.state === "pending" || job.state === "running" || job.state === "awaiting_confirmation") {
                    const after = Date.now() + localCreationReadDelay(job, waitStarted);
                    reads.current.set(run.id, { after, failures: 0 });
                    wakeAt.current?.(after);
                } else reads.current.delete(run.id);
                if (run.state !== next.state || run.localQueue !== next.localQueue || run.detail !== next.detail || run.canRetrieve !== next.canRetrieve ||
                    run.confirmationCredits !== next.confirmationCredits || run.needsConfirmation || run.request) record(next);
                return;
            }
            const prompt = job.prompt || run.request?.prompt;
            if (job.kind === "text" && job.text) {
                const response = job.text;
                reads.current.delete(run.id);
                updateRun(nodeId, run.id, node => bindNativeNodeText(node, next, response, prompt));
                return;
            }
            if (!job.resourceId) throw new Error("渠道已结束，但没有返回可用的媒体。");
            const media = await getResource(job.resourceId, { signal });
            if (!current()) return;
            if (media.kind !== run.kind || media.status !== "ready") throw new Error("渠道结果还未准备好，或媒体类型与节点不一致。");
            reads.current.delete(run.id);
            updateRun(nodeId, run.id, node => {
                const result = bindNativeNodeMedia(node, next, media, prompt);
                return result.metadata?.externalCreation?.runId === run.id
                    ? { ...result, metadata: withShotHistory(result.metadata, job.angleIds) } : result;
            });
        } catch (error) {
            if (!current()) return;
            if (error instanceof ApiError && action === "submit" && error.status === 400) {
                record({ ...run, state: "failed", request: undefined, detail: error.message });
                return;
            }
            const failures = (reads.current.get(run.id)?.failures ?? 0) + 1;
            const retry = localCreationReadRetry(error, failures);
            reads.current.set(run.id, { after: retry ? Date.now() + retry.delay : Infinity, failures });
            if (retry) wakeAt.current?.(Date.now() + retry.delay);
            const detail = retry?.detail ?? (error instanceof Error ? error.message : "无法确认渠道状态。");
            if (!run.needsConfirmation || run.detail !== detail || run.request !== accepted.request) {
                record({ ...accepted, needsConfirmation: true, detail });
            }
        } finally {
            operations.current.delete(run.id);
        }
    }, [canvasId, lifetime, nodesRef, queryClient, updateRun]);

    useEffect(() => {
        if (!enabled) return;
        const controller = new AbortController();
        const schedule = reads.current;
        let timer: number | undefined;
        let due = Infinity;
        const arm = (time: number) => {
            if (controller.signal.aborted || time >= due) return;
            window.clearTimeout(timer);
            due = time;
            timer = window.setTimeout(tick, Math.max(0, time - Date.now()));
        };
        const tick = () => {
            window.clearTimeout(timer);
            due = Infinity;
            const now = Date.now();
            let next = now + 2000;
            for (const node of nodesRef.current) {
                const run = node.metadata?.nativeCreation;
                if (!run || operations.current.has(run.id)) continue;
                if (isNativeCanvasCreationActive(run) || run.state === "awaiting_confirmation" || run.needsConfirmation) {
                    const after = schedule.get(run.id)?.after ?? 0;
                    if (after > now) next = Math.min(next, after);
                    else void observe(node.id, run, "read", controller.signal);
                }
            }
            arm(next);
        };
        wakeAt.current = arm;
        tick();
        const wake = () => { if (!document.hidden) tick(); };
        window.addEventListener("online", wake);
        document.addEventListener("visibilitychange", wake);
        return () => {
            controller.abort();
            wakeAt.current = null;
            window.clearTimeout(timer);
            window.removeEventListener("online", wake);
            document.removeEventListener("visibilitychange", wake);
            schedule.clear();
        };
    }, [enabled, nodesRef, observe]);

    async function submit(nodeId: string, input: CanvasNativeNodeRequest, id = createClientId()) {
        const node = nodesRef.current.find(item => item.id === nodeId);
        const expectedType = { image: CanvasNodeType.Image, video: CanvasNodeType.Video, audio: CanvasNodeType.Audio, text: CanvasNodeType.Text }[input.kind];
        if (!live.current.enabled || !node || node.type !== expectedType ||
            isCanvasNodeGenerating(node) || node.metadata?.locked ||
            node.metadata?.nativeCreation?.state === "awaiting_confirmation") return false;
        const status = queryClient.getQueryData<LocalCreationStatus>(localCreationStatusKey(input.provider));
        const modelLabel = input.modelLabel || (input.model && localCreationModelLabel(input.model, status));
        const run: CanvasNativeCreationRun = { ...input, assistantTurnId: input.assistantTurnId ?? null,
            modelLabel, id, startedAt: Date.now(), sourceMedia: mediaConversionSourceFingerprint(node), state: "submitting" };
        const updated = nodesRef.current.map(item => item.id === nodeId ? withNativeRun(item, run) : item);
        const owner = lifetime.capture(canvasId);
        operations.current.add(run.id);
        setNodes(updated);
        try {
            await persistCanvasDocument(canvasId, { nodes: nodesRef.current });
        } catch {
            if (lifetime.matches(owner, live.current.canvasId)) {
                updateRun(nodeId, run.id, item => ({ ...item, metadata: { ...item.metadata, nativeCreation: {
                    ...run, state: "failed", request: undefined, detail: "无法保存节点任务记录，请重试。",
                } } }));
                void message.error("无法保存节点任务记录，请重试。");
            }
            return false;
        } finally {
            operations.current.delete(run.id);
        }
        if (!lifetime.matches(owner, live.current.canvasId)) return false;
        await observe(nodeId, run, "submit");
        return true;
    }

    return {
        enabled,
        submit,
        async recoverAngles(nodeId: string, runId: string) {
            const owner = lifetime.capture(canvasId);
            if (!enabled || operations.current.has(runId)) return;
            operations.current.add(runId);
            try {
                const ids = await recoverShots(canvasId, runId);
                if (!live.current.enabled || !lifetime.matches(owner, live.current.canvasId)) return;
                setNodes(nodes => nodes.map(node => node.id === nodeId && node.metadata?.externalCreation?.runId === runId
                    ? { ...node, metadata: withShotHistory(node.metadata, ids) } : node));
                void message.success("已将其他角度保存到生成历史");
            } catch (error) {
                void message.error(error instanceof Error ? error.message : "补取失败");
            } finally { operations.current.delete(runId); }
        },
        resume: (nodeId: string, run: CanvasNativeCreationRun, allowResubmit = false) => observe(nodeId, run, "resume", undefined, allowResubmit),
        confirm: (nodeId: string, run: CanvasNativeCreationRun) => observe(nodeId, run, "confirm"),
    };
}
