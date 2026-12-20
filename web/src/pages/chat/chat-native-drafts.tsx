import { audioSlotForTitle, mediaLabels } from "@/lib/canvas/media-slots";
import { Button, Select } from "antd";
import { useState } from "react";
import { isCanvasNodeGenerating } from "@/lib/canvas/canvas-node-task-state";
import { storyboardRowReferenceNodeIds } from "@/lib/canvas/canvas-storyboard-materializer";
import { externalProviderLabel, localCreationChannelId, localCreationModelLabel, localCreationProvidersByKind } from "@/lib/creation-channels";
import type { AssistantTurn } from "@/services/api/agent-assistant";
import { resourceIdFromStorageKey } from "@/services/api/resources";
import { decodeChannelModel } from "@/stores/use-config-store";
import type { CanvasConnection, CanvasNodeData, StoryboardRow } from "@/types/canvas";
import type { useCanvasNativeNodeGeneration } from "../canvas/use-canvas-native-node-generation";

export type ChatNativeGeneration = Pick<ReturnType<typeof useCanvasNativeNodeGeneration>, "enabled" | "submit" | "resume" | "confirm">;

const kinds = { image: "图片", video: "视频", audio: "音频" };
const states = {
    submitting: "正在提交", running: "正在生成", pending: "等待渠道返回", awaiting_confirmation: "等待确认费用",
    completed: "已生成", interrupted: "任务中断", failed: "生成失败",
};

function draftShots(nodes: CanvasNodeData[], created: Set<string>) {
    const shots = new Map<string, { board: CanvasNodeData; row: StoryboardRow; rows: StoryboardRow[] } | null>();
    for (const board of nodes) {
        if (board.type !== "script") continue;
        for (const row of board.metadata?.storyboard?.rows ?? []) {
            for (const id of [row.imageNodeId, row.videoNodeId]) {
                if (!id || !created.has(id)) continue;
                const previous = shots.get(id);
                if (previous === undefined) shots.set(id, { board, row, rows: [row] });
                else if (previous?.board === board && row.videoNodeId === id) previous.rows.push(row);
                else shots.set(id, null);
            }
        }
    }
    // Only explicitly grouped videos can have more than one owner. A stale
    // group must not silently fall back to an unrelated attachment.
    for (const node of nodes) {
        if (!created.has(node.id)) continue;
        const shot = shots.get(node.id);
        const ids = node.type === "video" ? node.metadata?.storyboardRowIds : undefined;
        if (ids?.length) {
            if (!shot || ids.length < 2 || ids.length !== shot.rows.length ||
                !ids.every((id, i) => shot.rows[i].id === id && shot.rows[i].videoNodeId === node.id)) shots.set(node.id, null);
        } else if (shot && shot.rows.length > 1) shots.set(node.id, null);
    }
    return shots;
}

// Only the authoritative change receipt can bind a turn to a local draft.
export function nativeTurnNodes(canvasId: string, turn: AssistantTurn, nodes: CanvasNodeData[], connections: CanvasConnection[] = []) {
    if (!turn.nativeMedia || !turn.change) return [];
    const changes = turn.change.canvasChanges;
    const ids = changes?.length ? changes.find(change => change.canvasId === canvasId)?.createdNodeIds : turn.change.createdNodeIds;
    if (!ids?.length) return [];
    const created = new Set(ids);
    const shots = draftShots(nodes, created);
    const byId = new Map(nodes.map(node => [node.id, node]));
    const frames = turn.attachments?.filter(item => item.purpose === "first-frame") || [];
    const attachments = [...(turn.attachments || []), ...(turn.supplementInputs || []).flatMap(input => input.attachments || [])];
    const photos = attachments.filter(a => a.kind === "image" && a.resourceId &&
        a.purpose !== "first-frame" && a.purpose !== "last-frame");
    return nodes.flatMap(node => {
        if (!created.has(node.id) || !Object.hasOwn(kinds, node.type)) return [];
        const kind = node.type as keyof typeof kinds;
        const slot = kind === "audio" ? audioSlotForTitle(node.title || "") : kind;
        const choice = (slot && turn.nativeMedia?.[slot]) || turn.nativeMedia?.[kind];
        const decoded = choice?.model ? decodeChannelModel(choice.model) : null;
        if (!choice || !decoded?.model) return [];
        const provider = localCreationProvidersByKind[kind].find(item => localCreationChannelId(item) === decoded.channelId);
        const model = decoded.model === "@default" ? undefined : decoded.model;
        const shot = shots.get(node.id);
        // A binding narrows the user's attachments. It never authorizes uploading another canvas resource.
        const frameId = shot === undefined ? (frames.length === 1 ? frames[0].nodeId : undefined) : shot?.row.imageNodeId;
        const source = kind === "video" && frameId ? byId.get(frameId) : undefined;
        const origin = source?.metadata?.externalCreation;
        const resourceId = resourceIdFromStorageKey(source?.metadata?.storageKey);
        const firstFrame = provider === "lovart" && origin?.provider === "lovart" && origin.runId && source?.type === "image" && resourceId &&
            (shot ? attachments : frames).some(a => a.kind === "image" && a.purpose === "first-frame" && a.nodeId === frameId && a.resourceId === resourceId)
            ? { jobId: origin.runId, resourceId } : undefined;
        const missingFrame = kind === "video" && !firstFrame && (shot ? Boolean(frameId) : frames.length > 0);
        const supportsImage = kind === "image" && ((provider === "codex" && (!model || model === "image_gen")) ||
            (provider === "gemini-web" && model === "Nano Banana 3"));
        const refs = shot && kind === "image" ? storyboardRowReferenceNodeIds(shot.board, shot.row, nodes, connections, false, node.id)
            .filter(id => byId.get(id)?.type === "image") : [];
        const eligible = !supportsImage || shot === null ? [] : shot ? photos.filter(a => refs.some(id =>
            (!a.nodeId || a.nodeId === id) && resourceIdFromStorageKey(byId.get(id)?.metadata?.storageKey) === a.resourceId)) : photos;
        const images = [...new Map(eligible.map(a => [a.resourceId, a])).values()];
        const clip = shot && shot.rows.length > 1 ? shot.rows : undefined;
        const duration = Number(node.metadata?.seconds);
        const badDuration = clip && (!Number.isInteger(duration) || duration < 1 || duration > 60);
        const warning = badDuration ? "请先将合拍视频的总时长调整为 1 至 60 的整数秒。"
            : shot === null ? "多个镜头绑定了同一草稿，请在分镜表中确认归属后再生成。"
            : shot && missingFrame ? "本镜需要对应的 Lovart 首帧。请在本轮将该图片指定为首帧，并使用 Lovart 视频。"
            : clip ? `共 ${clip.length} 镜，一次生成一段视频。${firstFrame ? "只发送第一镜已指定的首帧，其余镜头按提示词生成。" : "仅发送提示词，不会上传分镜中的图片。"}`
            : refs.length && !supportsImage ? "当前渠道无法直接传入本镜参考图，可选择仅使用提示词。"
            : refs.length > images.length ? `本镜关联 ${refs.length} 张参考图，本轮可选 ${images.length} 张。只会发送你选择的图片。`
            : "";
        return provider ? [{ node, kind, label: slot ? mediaLabels[slot] : kinds[kind], provider, model,
            choice: clip && !badDuration ? { ...choice, durationSeconds: duration } : choice,
            firstFrame, missingFrame, images, warning, ambiguous: shot === null || Boolean(badDuration), referenceCount: shot ? refs.length : images.length }] : [];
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
    const [selected, select] = useState<string>();
    const images = draft.images;
    const valid = images.filter(a => a.bytes <= 4 * 1024 * 1024 && /^image\/(png|jpeg|webp)$/i.test(a.mimeType));
    const previous = selected ?? run?.referenceResourceId;
    const reference = previous === "" || valid.some(a => a.resourceId === previous) ? previous
        : draft.referenceCount === 1 && valid.length === 1 ? valid[0].resourceId : undefined;
    const needsChoice = draft.referenceCount > 0 && reference === undefined;
    const prompt = run?.request?.prompt || (meta?.storyboardRowIds?.length ? meta.composerContent?.trim() : undefined) || meta?.prompt?.trim();
    if (!prompt || meta?.content || meta?.storageKey || meta?.taskId ||
        (run && (run.kind !== kind || run.provider !== provider || (model && model !== run.model) || run.state === "completed"))) return null;

    const { size: ratio, resolution, durationSeconds, modelParams, thinking, voice } = choice;
    const channel = kind === "audio" && provider === "google-flow" ? "Flow Music" : externalProviderLabel[provider];
    const settings = [channel, model && localCreationModelLabel(model), ratio, resolution, durationSeconds && durationSeconds + " 秒", ...Object.entries(modelParams || {}).map(([k,v]) => k + " " + v), thinking, voice].filter(Boolean);
    const quote = run?.state === "awaiting_confirmation" && !run.needsConfirmation && run.confirmationCredits !== undefined;
    const retrieve = run && (run.needsConfirmation || run.state === "awaiting_confirmation" || (run.state === "failed" && run.canRetrieve));
    const busy = isCanvasNodeGenerating(node) && !retrieve;
    // Later user instructions retire unsubmitted drafts. Existing jobs keep
    // their original ID and can still be checked or confirmed without resubmission.
    if (!latest && !retrieve && !busy) return null;
    const blocked = disabled || meta?.locked || !generation.enabled || ((missingFrame || needsChoice || draft.ambiguous) && !retrieve);
    const submit = async () => {
        if (working || blocked || busy) return;
        setWorking(true);
        try {
            if (quote) await generation.confirm(node.id, run);
            else if (retrieve) await generation.resume(node.id, run);
            else await generation.submit(node.id, { provider, kind, model, ratio, resolution, durationSeconds, modelParams, thinking, voice, firstFrame, referenceResourceId: reference || undefined, request: { prompt } });
        } finally {
            setWorking(false);
        }
    };
    return <section className="canvas-assistant-card chat-native-draft" aria-label={draft.label + "生成确认"}>
        <strong>{node.title || kinds[kind]}</strong>
        <span className="canvas-assistant-meta">{settings.join(" · ")}</span>
        <p>{prompt}</p>
        {draft.warning && !busy && !retrieve && <span className="canvas-assistant-meta">{draft.warning}</span>}
        {draft.referenceCount > 0 && !busy && !retrieve && <div>
            <span className="canvas-assistant-meta">发送给 {channel} 的参考图</span>
            <Select aria-label="生图参考图" style={{ width: "100%" }} value={reference} disabled={working || disabled}
                placeholder="选择一张参考图或仅使用提示词" onChange={select}
                options={[{ value: "", label: "仅使用提示词" }, ...images.map(a => ({
                    value: a.resourceId, label: a.name || "参考图", disabled: !valid.includes(a),
                }))]}/>
            {valid.length < images.length && <small>仅支持 4 MB 以内的 PNG、JPEG 或 WebP。不可用的图片已置灰。</small>}
        </div>}
        {!run && !images.length && !draft.warning && <span className="canvas-assistant-meta">{missingFrame ? "无法直接传入指定首帧。请使用 Lovart 生成的图片和 Lovart 视频，或在画布调整引用。" :
            firstFrame ? "已关联指定的 Lovart 首帧" : "将按上方提示词生成，不会把原附件直接传给生成模型。"}</span>}
        {run && <span className="canvas-assistant-meta" role="status">{run.detail || states[run.state]}</span>}
        <div className="canvas-assistant-card-actions">
            <Button size="small" type="primary" loading={working || busy} disabled={blocked} onClick={submit}>
                {quote ? "确认预计 " + run.confirmationCredits + " 积分" : retrieve ? "核对任务状态" : busy ? "生成中" : "生成" + draft.label}
            </Button>
            <Button size="small" type="text" onClick={() => onLocate([node.id])}>查看节点</Button>
        </div>
    </section>;
}

export function NativeChatDrafts({ canvasId, turn, nodes, connections, ...props }: DraftProps & { canvasId: string; turn: AssistantTurn; nodes: CanvasNodeData[]; connections?: CanvasConnection[] }) {
    return nativeTurnNodes(canvasId, turn, nodes, connections).map(draft => <Draft key={draft.node.id} draft={draft} {...props} latest={props.latest && !turn.proposalsInvalidated}/>);
}
