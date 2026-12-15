import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { App } from "antd";
import { isCanvasNodeGenerating, isNativeCanvasCreationActive } from "@/lib/canvas/canvas-node-task-state";
import { mediaConversionSourceFingerprint } from "@/lib/canvas/media-conversion-fingerprint";
import { createClientId } from "@/lib/client-id";
import { confirmLocalCreation, getLocalCreation, retrieveLocalCreation, submitLocalCreation, type LocalCreationJob } from "@/services/api/local-creation";
import { ApiError } from "@/services/api/request";
import { getResource } from "@/services/api/resources";
import { persistCanvasDocument } from "@/services/local-workspace-repository";
import { CanvasNodeType, type CanvasCreationSettings, type CanvasNativeCreationRun, type CanvasNodeData } from "@/types/canvas";
import { recoverShots, withShotHistory } from "./shot-history";
import { bindNativeNodeMedia, bindNativeNodeText, matchesNativeJob } from "./canvas-native-node-media";
import { useCanvasOwnerLifetime } from "./canvas-owner-epoch";

export type CanvasNativeNodeRequest = Required<Pick<CanvasNativeCreationRun, "provider" | "kind" | "request">> & CanvasCreationSettings;

type Options = {
    canvasId: string;
    enabled: boolean;
    nodesRef: { current: CanvasNodeData[] };
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
};

export function useCanvasNativeNodeGeneration({ canvasId, enabled, nodesRef, setNodes }: Options) {
    const { message } = App.useApp();
    const { lifetime } = useCanvasOwnerLifetime(canvasId);
    const live = useRef({ canvasId, enabled });
    live.current = { canvasId, enabled };
    const operations = useRef(new Set<string>());

    const updateRun = useCallback((nodeId: string, runId: string, update: (node: CanvasNodeData) => CanvasNodeData) => {
        setNodes(nodes => nodes.map(node => node.id === nodeId && node.metadata?.nativeCreation?.id === runId ? update(node) : node));
    }, [setNodes]);

    const observe = useCallback(async (nodeId: string, run: CanvasNativeCreationRun, action: "read" | "resume" | "submit" | "confirm", signal?: AbortSignal) => {
        const owner = lifetime.capture(canvasId);
        const current = () => live.current.enabled && !signal?.aborted && lifetime.matches(owner, live.current.canvasId)
            && nodesRef.current.some(node => node.id === nodeId && node.metadata?.nativeCreation?.id === run.id);
        if (!current() || operations.current.has(run.id)) return;
        operations.current.add(run.id);
        const record = (next: CanvasNativeCreationRun) => {
            if (current()) updateRun(nodeId, run.id, node => ({ ...node, metadata: { ...node.metadata, nativeCreation: next } }));
        };
        const send = () => {
            if (!run.request) throw new Error("没有可以重试的请求。");
            const { model, ratio, resolution, durationSeconds, modelParams, thinking, voice, firstFrame, referenceNodeId, referenceResourceId, kind } = run;
            return submitLocalCreation(canvasId, run.provider, run.id, { model, ratio, resolution, durationSeconds, modelParams, thinking, voice, firstFrame, referenceNodeId, referenceResourceId, ...run.request, kind });
        };
        try {
            let job: LocalCreationJob;
            if (action === "submit") {
                // Keep the same admission ID after a lost response or a reload.
                job = await send();
            } else if (action === "confirm") {
                if (run.confirmationCredits === undefined) return;
                job = await confirmLocalCreation(canvasId, run.id, run.confirmationCredits);
            } else {
                try {
                    job = await getLocalCreation(canvasId, run.id, signal);
                } catch (error) {
                    if (action !== "resume" || !current() || !run.request || !(error instanceof ApiError && error.status === 404)) throw error;
                    job = await send();
                }
            }
            if (!current() || !matchesNativeJob(run, job)) return;
            if ((job.providerJobId && job.state === "pending") ||
                (action === "resume" && ((job.state === "failed" && (job.providerJobId || job.canRetryMedia)) ||
                    (job.state === "awaiting_confirmation" && job.providerJobId)))) {
                job = await retrieveLocalCreation(canvasId, run.id);
            }
            if (!current() || !matchesNativeJob(run, job)) return;
            const next = { ...run, ...job.settings, state: job.state, request: undefined, detail: job.detail, needsConfirmation: undefined,
                confirmationCredits: job.confirmationCredits,
                canRetrieve: Boolean(job.providerJobId || job.canRetryMedia) && job.state !== "completed" };
            if (job.state !== "completed") {
                if (run.state !== next.state || run.detail !== next.detail || run.canRetrieve !== next.canRetrieve || run.confirmationCredits !== next.confirmationCredits || run.needsConfirmation) record(next);
                return;
            }
            const prompt = job.prompt || run.request?.prompt;
            if (job.kind === "text" && job.text) {
                const response = job.text;
                updateRun(nodeId, run.id, node => bindNativeNodeText(node, next, response, prompt));
                return;
            }
            if (!job.resourceId) throw new Error("渠道已结束，但没有返回可用的媒体。");
            const media = await getResource(job.resourceId, { signal });
            if (!current()) return;
            if (media.kind !== run.kind || media.status !== "ready") throw new Error("渠道结果还未准备好，或媒体类型与节点不一致。");
            updateRun(nodeId, run.id, node => {
                const result = bindNativeNodeMedia(node, next, media, prompt);
                return result.metadata?.externalCreation?.runId === run.id
                    ? { ...result, metadata: withShotHistory(result.metadata, job.angleIds) } : result;
            });
        } catch (error) {
            if (error instanceof ApiError && action === "submit" && error.status === 400) {
                record({ ...run, state: "failed", request: undefined, detail: error.message });
                return;
            }
            record({ ...run, needsConfirmation: true, detail: error instanceof Error ? error.message : "无法确认渠道状态。" });
        } finally {
            operations.current.delete(run.id);
        }
    }, [canvasId, lifetime, nodesRef, updateRun]);

    useEffect(() => {
        if (!enabled) return;
        const controller = new AbortController();
        const tick = () => {
            for (const node of nodesRef.current) {
                const run = node.metadata?.nativeCreation;
                if (run && !run.needsConfirmation && (isNativeCanvasCreationActive(run) || run.state === "awaiting_confirmation")) {
                    void observe(node.id, run, "read", controller.signal);
                }
            }
        };
        const timer = window.setInterval(tick, 5000);
        return () => { controller.abort(); window.clearInterval(timer); };
    }, [enabled, nodesRef, observe]);

    async function submit(nodeId: string, input: CanvasNativeNodeRequest, id = createClientId()) {
        const node = nodesRef.current.find(item => item.id === nodeId);
        const expectedType = { image: CanvasNodeType.Image, video: CanvasNodeType.Video, audio: CanvasNodeType.Audio, text: CanvasNodeType.Text }[input.kind];
        if (!live.current.enabled || !node || node.type !== expectedType ||
            isCanvasNodeGenerating(node) || node.metadata?.locked ||
            node.metadata?.nativeCreation?.state === "awaiting_confirmation") return false;
        const run: CanvasNativeCreationRun = { ...input, id, sourceMedia: mediaConversionSourceFingerprint(node), state: "submitting" };
        const updated = nodesRef.current.map(item => item.id === nodeId ? { ...item, metadata: { ...item.metadata, nativeCreation: run } } : item);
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
        resume: (nodeId: string, run: CanvasNativeCreationRun) => observe(nodeId, run, "resume"),
        confirm: (nodeId: string, run: CanvasNativeCreationRun) => observe(nodeId, run, "confirm"),
    };
}
