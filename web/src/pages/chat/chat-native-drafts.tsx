import { Button } from "antd";
import { useState } from "react";
import { isCanvasNodeGenerating } from "@/lib/canvas/canvas-node-task-state";
import { externalProviderLabel, localCreationChannelId, localCreationModelLabel, localCreationProvidersByKind } from "@/lib/creation-channels";
import type { AssistantTurn } from "@/services/api/agent-assistant";
import { resourceIdFromStorageKey } from "@/services/api/resources";
import { decodeChannelModel } from "@/stores/use-config-store";
import type { CanvasNodeData } from "@/types/canvas";
import type { useCanvasNativeNodeGeneration } from "../canvas/use-canvas-native-node-generation";

export type ChatNativeGeneration = Pick<ReturnType<typeof useCanvasNativeNodeGeneration>, "enabled" | "submit" | "resume" | "confirm">;

const kinds = { image: "图片", video: "视频", audio: "音频" };
const states = {
    submitting: "正在提交", running: "正在生成", pending: "等待渠道返回", awaiting_confirmation: "等待确认费用",
    completed: "已生成", interrupted: "任务中断", failed: "生成失败",
};

// Only the authoritative change receipt can bind a turn to a local draft.
export function nativeTurnNodes(canvasId: string, turn: AssistantTurn, nodes: CanvasNodeData[]) {
    if (!turn.nativeMedia || !turn.change) return [];
    const changes = turn.change.canvasChanges;
    const ids = changes?.length ? changes.find(change => change.canvasId === canvasId)?.createdNodeIds : turn.change.createdNodeIds;
    if (!ids?.length) return [];
    const created = new Set(ids);
    const frames = turn.attachments?.filter(item => item.purpose === "first-frame") || [];
    const frame = frames.length === 1 ? frames[0] : undefined;
    const origin = frame?.nodeId ? nodes.find(source => source.id === frame.nodeId && source.type === "image" &&
        resourceIdFromStorageKey(source.metadata?.storageKey) === frame.resourceId)?.metadata?.externalCreation : undefined;
    return nodes.flatMap(node => {
        if (!created.has(node.id) || !Object.hasOwn(kinds, node.type)) return [];
        const kind = node.type as keyof typeof kinds;
        const choice = turn.nativeMedia?.[kind];
        const decoded = choice?.model ? decodeChannelModel(choice.model) : null;
        if (!choice || !decoded?.model) return [];
        const provider = localCreationProvidersByKind[kind].find(item => localCreationChannelId(item) === decoded.channelId);
        const model = decoded.model === "@default" ? undefined : decoded.model;
        const firstFrame = kind === "video" && provider === "lovart" && origin?.provider === "lovart" && origin.runId && frame
            ? { jobId: origin.runId, resourceId: frame.resourceId } : undefined;
        const missingFrame = kind === "video" && !firstFrame && frames.length > 0;
        return provider ? [{ node, kind, provider, model, choice, firstFrame, missingFrame }] : [];
    });
}

type DraftProps = {
    generation: ChatNativeGeneration;
    disabled: boolean;
    latest: boolean;
    onLocate: (ids: string[]) => void;
};

function Draft({ draft, generation, disabled, latest, onLocate }: DraftProps & { draft: ReturnType<typeof nativeTurnNodes>[number] }) {
    const [working, setWorking] = useState(false);
    const { node, kind, provider, model, choice, firstFrame, missingFrame } = draft;
    const meta = node.metadata;
    const run = meta?.nativeCreation;
    const prompt = run?.request?.prompt || meta?.prompt?.trim();
    if (!prompt || meta?.content || meta?.storageKey || meta?.taskId ||
        (run && (run.kind !== kind || run.provider !== provider || (model && model !== run.model) || run.state === "completed"))) return null;

    const { size: ratio, resolution, durationSeconds, thinking, voice } = choice;
    const channel = kind === "audio" && provider === "google-flow" ? "Flow Music" : externalProviderLabel[provider];
    const settings = [channel, model && localCreationModelLabel(model), ratio, resolution, durationSeconds && durationSeconds + " 秒", thinking, voice].filter(Boolean);
    const quote = run?.state === "awaiting_confirmation" && !run.needsConfirmation && run.confirmationCredits !== undefined;
    const retrieve = run && (run.needsConfirmation || run.state === "awaiting_confirmation" || (run.state === "failed" && run.canRetrieve));
    const busy = isCanvasNodeGenerating(node) && !retrieve;
    // Later user instructions retire unsubmitted drafts. Existing jobs keep
    // their original ID and can still be checked or confirmed without resubmission.
    if (!latest && !retrieve && !busy) return null;
    const blocked = disabled || meta?.locked || !generation.enabled || (missingFrame && !retrieve);
    const submit = async () => {
        if (working || blocked || busy) return;
        setWorking(true);
        try {
            if (quote) await generation.confirm(node.id, run);
            else if (retrieve) await generation.resume(node.id, run);
            else await generation.submit(node.id, { provider, kind, model, ratio, resolution, durationSeconds, thinking, voice, firstFrame, request: { prompt } });
        } finally {
            setWorking(false);
        }
    };
    return <section className="canvas-assistant-card chat-native-draft" aria-label={kinds[kind] + "生成确认"}>
        <strong>{node.title || kinds[kind]}</strong>
        <span className="canvas-assistant-meta">{settings.join(" · ")}</span>
        <p>{prompt}</p>
        {!run && <span className="canvas-assistant-meta">{missingFrame ? "无法直接传入指定首帧。请使用 Lovart 生成的图片和 Lovart 视频，或在画布调整引用。" :
            firstFrame ? "已关联指定的 Lovart 首帧" : "将按上方提示词生成，不会把原附件直接传给生成模型。"}</span>}
        {run && <span className="canvas-assistant-meta" role="status">{run.detail || states[run.state]}</span>}
        <div className="canvas-assistant-card-actions">
            <Button size="small" type="primary" loading={working || busy} disabled={blocked} onClick={submit}>
                {quote ? "确认预计 " + run.confirmationCredits + " 积分" : retrieve ? "核对任务状态" : busy ? "生成中" : "生成" + kinds[kind]}
            </Button>
            <Button size="small" type="text" onClick={() => onLocate([node.id])}>查看节点</Button>
        </div>
    </section>;
}

export function NativeChatDrafts({ canvasId, turn, nodes, ...props }: DraftProps & { canvasId: string; turn: AssistantTurn; nodes: CanvasNodeData[] }) {
    return nativeTurnNodes(canvasId, turn, nodes).map(draft => <Draft key={draft.node.id} draft={draft} {...props} latest={props.latest && !turn.proposalsInvalidated}/>);
}
