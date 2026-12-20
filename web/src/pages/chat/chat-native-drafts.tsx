import { audioSlotForTitle, mediaLabels } from "@/lib/canvas/media-slots";
import { Button, Select } from "antd";
import { useContext, useMemo, useState } from "react";
import { useLocalCreationStatus } from "@/hooks/use-local-creation-status";
import { changeImagePromptOption, imagePromptOptions } from "@/lib/canvas/image-prompt-ratio";
import { isCanvasNodeGenerating, isNativeCanvasCreationActive, nativeCreationStage } from "@/lib/canvas/canvas-node-task-state";
import { NativeCreationElapsed } from "@/components/canvas/canvas-node-generation-progress";
import { storyboardRowReferenceNodeIds } from "@/lib/canvas/canvas-storyboard-materializer";
import { externalProviderLabel, localCreationChannelId, localCreationModelLabel, localCreationProvidersByKind, webCreationProviders } from "@/lib/creation-channels";
import type { AssistantTurn } from "@/services/api/agent-assistant";
import { resourceIdFromStorageKey } from "@/services/api/resources";
import { decodeChannelModel } from "@/stores/use-config-store";
import type { CanvasConnection, CanvasCreationSettings, CanvasNodeData, StoryboardRow } from "@/types/canvas";
import { NativeGenerationCost } from "../canvas/native-generation-cost";
import { reviewedReference, type LiveNativeDispatch } from "../canvas/assistant-live-native";
import { CanvasCrewContext } from "../canvas/canvas-crew-context";
import { NativeSettingsButton } from "../canvas/canvas-native-generation-settings";
import { useNativeModelSettings } from "../canvas/use-native-model-settings";
import type { useCanvasNativeNodeGeneration } from "../canvas/use-canvas-native-node-generation";

export type ChatNativeGeneration = Pick<ReturnType<typeof useCanvasNativeNodeGeneration>, "enabled" | "submit" | "resume" | "confirm">;

const kinds = { image: "图片", video: "视频", audio: "音频" };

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
export function nativeTurnNodes(canvasId: string, turn: AssistantTurn, nodes: CanvasNodeData[], connections: CanvasConnection[] = [], dispatch?: LiveNativeDispatch) {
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
    const drafts = nodes.flatMap(node => {
        if (!created.has(node.id) || !Object.hasOwn(kinds, node.type)) return [];
        const owner = node.metadata?.nativeCreation?.assistantTurnId;
        if (owner !== undefined && owner !== turn.turnId) return [];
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
        const reviewed = kind === "video" && !!turn.creativeReview?.frames?.length;
        const bound = reviewed && !attachments.length ? reviewedReference(turn, provider, node.id, ids, byId, connections, frameId) : undefined;
        const firstFrame = reviewed ? bound?.firstFrame : provider === "lovart" && origin?.provider === "lovart" && origin.runId && source?.type === "image" && resourceId &&
            (shot ? attachments : frames).some(a => a.kind === "image" && a.purpose === "first-frame" && a.nodeId === frameId && a.resourceId === resourceId)
            ? { jobId: origin.runId, resourceId } : undefined;
        const missingFrame = reviewed ? !bound : kind === "video" && !firstFrame && (shot ? Boolean(frameId) : frames.length > 0);
        const supportsImage = (provider === "pippit" && !shot && kind === "video") || kind === "image" && ((provider === "codex" && (!model || model === "image_gen")) ||
            provider === "pippit" || (provider === "gemini-web" && model === "Nano Banana 3"));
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
            : reviewed && !bound ? "无法把已确认的图片与当前视频逐镜对应。请核对图片、镜头顺序和渠道。"
            : shot && missingFrame ? "本镜需要对应的 Lovart 首帧。请在本轮将该图片指定为首帧，并使用 Lovart 视频。"
            : clip ? `共 ${clip.length} 镜，一次生成一段视频。${firstFrame ? "只发送第一镜已指定的首帧，其余镜头按提示词生成。" : "仅发送提示词，不会上传分镜中的图片。"}`
            : refs.length && !supportsImage ? "当前渠道无法直接传入本镜参考图，可选择仅使用提示词。"
            : refs.length > images.length ? `本镜关联 ${refs.length} 张参考图，本轮可选 ${images.length} 张。只会发送你选择的图片。`
            : "";
        const automatic = !missingFrame && !warning && !images.length && (!firstFrame || reviewed) && !refs.length &&
            !attachments.length && !clip ? dispatch?.forNode(canvasId, turn, node, bound) : undefined;
        return provider ? [{ node, turnId: turn.turnId, kind, label: slot ? mediaLabels[slot] : kinds[kind], provider, model, automatic,
            direct: dispatch?.nodeIds.includes(node.id) === true, reviewedImage: bound?.referenceResourceId,
            choice: clip && !badDuration ? { ...choice, durationSeconds: duration } : choice,
            firstFrame, missingFrame, images, warning, ambiguous: shot === null || Boolean(badDuration), referenceCount: shot ? refs.length : images.length }] : [];
    });
    if (dispatch) scheduleNativeBatch(dispatch, drafts);
    return drafts;
}

export type NativeTurnDrafts = ReturnType<typeof nativeTurnNodes>;
type DispatchBlock = { dispatch: LiveNativeDispatch; reason: string };

// In the canvas the sidebar reads the exact same drafts as the crew. Standalone
// conversations have no dispatch permission and only project their own history.
export function useNativeTurnDrafts({ canvasId, turns }: { canvasId: string; turns: readonly AssistantTurn[] },
    nodes?: CanvasNodeData[], connections?: CanvasConnection[], enabled = true, dispatch?: LiveNativeDispatch, blocked?: DispatchBlock) {
    const shared = useContext(CanvasCrewContext)?.drafts;
    return useMemo(() => shared ?? new Map(turns.filter(turn => enabled && turn.nativeMedia).map(turn => {
        const ticket = turn === turns.at(-1) ? dispatch : undefined;
        const items = nativeTurnNodes(canvasId, turn, nodes ?? [], connections, ticket);
        if (ticket && blocked?.dispatch === ticket) {
            for (const draft of items) {
                if (draft.automatic) draft.warning = blocked.reason;
                draft.automatic = undefined;
            }
        }
        return [turn.turnId, items];
    })), [shared, enabled, turns, canvasId, nodes, connections, dispatch, blocked]);
}

export type NativeTurnStage = { label: string; state: "working" | "waiting" | "attention" | "done"; startedAt?: number; completedAt?: number };

export function nativeOutput(draft: NativeTurnDrafts[number]) {
    const { node, provider, kind } = draft;
    const meta = node.metadata;
    const run = meta?.nativeCreation;
    return run?.state === "completed" && run.provider === provider && run.kind === kind &&
        meta?.externalCreation?.runId === run.id && meta.status === "success" && Boolean(meta.storageKey || meta.content);
}

export function nativeDraftRun(draft: NativeTurnDrafts[number]) {
    const { node, provider, model, kind, turnId } = draft;
    const run = node.metadata?.nativeCreation;
    if (!run || (run.assistantTurnId !== undefined && run.assistantTurnId !== turnId) ||
        run.kind !== kind || run.provider !== provider || (model && model !== run.model)) return;
    if (run.state !== "completed" || nativeOutput(draft)) return run;
}

// All independent nodes in the live receipt are eligible immediately. Only
// browser automation shares a tab that must finish one request at a time.
function scheduleNativeBatch(dispatch: LiveNativeDispatch, drafts: NativeTurnDrafts): void {
    const byId = new Map(drafts.map(item => [item.node.id, item]));
    const ready: NonNullable<NativeTurnDrafts[number]["automatic"]>[] = [];
    let sharedTab = false;
    let busy = false;
    let paused = false;
    // Count all admissions first. Receipts can settle in any order and the
    // z-order of nodes on the canvas does not define the user's shot order.
    for (const id of dispatch.nodeIds) {
        const item = byId.get(id);
        if (item && Object.hasOwn(webCreationProviders, item.provider)) sharedTab = true;
        if (item?.automatic) {
            ready.push(item.automatic);
            continue;
        }
        const run = item && nativeDraftRun(item);
        if (!item || !run || run.assistantTurnId !== item.turnId) {
            // A missing, replaced or edited draft invalidates the remaining grant.
            for (const draft of drafts) draft.automatic = undefined;
            return;
        }
        if (isNativeCanvasCreationActive(run)) busy = true;
        if (run.needsConfirmation || run.state === "awaiting_confirmation" || run.state === "interrupted" ||
            (run.state === "failed" && run.canRetrieve)) paused = true;
    }
    for (const permit of ready) {
        if (paused) permit.queueReason = "等待核对同批任务";
        else if (sharedTab && busy) permit.queueReason = "排队中，等待空位";
        else busy = true;
    }
}

export function awaitingDraftSubmission({ node }: NativeTurnDrafts[number]) {
    const m = node.metadata;
    return Boolean(m?.prompt?.trim() && !m.nativeCreation && !m.storageKey && !m.content && !m.taskId);
}

// Draft completion and media delivery are independent. Ignore replaced
// outputs and unrelated providers when following this turn on the canvas.
export function nativeTurnStage(drafts: NativeTurnDrafts, editable: boolean): NativeTurnStage | undefined {
    const runs = drafts.flatMap(draft => nativeDraftRun(draft) ?? []);
    const starts = runs.flatMap(run => run.startedAt ?? []);
    const startedAt = starts.length ? Math.min(...starts) : undefined;
    const active = runs.find(run => !run.needsConfirmation && !run.localQueue && isNativeCanvasCreationActive(run));
    if (active) return { label: nativeCreationStage(active), state: "working", startedAt };
    const queued = runs.find(run => !run.needsConfirmation && run.localQueue && run.state === "running");
    if (queued) return { label: nativeCreationStage(queued), state: "waiting", startedAt };
    const blocked = runs.find(run => run.state !== "completed");
    if (blocked) return { label: nativeCreationStage(blocked), state: blocked.state === "awaiting_confirmation" && !blocked.needsConfirmation
        ? "waiting" : "attention" };
    if (editable && drafts.some(item => item.automatic && !item.automatic.queueReason)) return { label: "正在核对生成参数", state: "working" };
    if (editable && drafts.some(awaitingDraftSubmission)) return { label: "等待确认生成", state: "waiting" };
    if (runs.length && !drafts.some(awaitingDraftSubmission)) {
        const ends = runs.flatMap(run => run.completedAt ?? []);
        return { label: "已回填画布", state: "done", startedAt: starts.length === runs.length ? startedAt : undefined,
            completedAt: ends.length === runs.length ? Math.max(...ends) : undefined };
    }
}

type DraftProps = {
    generation: ChatNativeGeneration;
    disabled: boolean;
    latest: boolean;
    onLocate: (ids: string[]) => void;
};

function Draft({ draft, generation, disabled, latest, onLocate, canvasId }: DraftProps & { canvasId: string; draft: ReturnType<typeof nativeTurnNodes>[number] }) {
    const [working, setWorking] = useState(false);
    const { node, kind, provider, model, choice, firstFrame, missingFrame } = draft;
    const meta = node.metadata;
    const run = meta?.nativeCreation;
    const [selected, select] = useState<string>();
    const images = draft.images;
    const valid = images.filter(a => a.bytes <= 4 * 1024 * 1024 && /^image\/(png|jpeg|webp)$/i.test(a.mimeType));
    const previous = selected ?? run?.referenceResourceId;
    const reference = draft.reviewedImage || (previous === "" || valid.some(a => a.resourceId === previous) ? previous
        : draft.referenceCount === 1 && valid.length === 1 ? valid[0].resourceId : undefined);
    const needsChoice = draft.referenceCount > 0 && reference === undefined;
    const original = run?.request?.prompt || (meta?.storyboardRowIds?.length ? meta.composerContent?.trim() : undefined) || meta?.prompt?.trim();
    const quote = run?.state === "awaiting_confirmation" && !run.needsConfirmation && run.confirmationCredits !== undefined;
    const retrieve = run && (run.needsConfirmation || run.state === "awaiting_confirmation" || (run.state === "failed" && run.canRetrieve));
    const busy = isCanvasNodeGenerating(node) && !retrieve;
    const editing = !!(latest && original && !busy && !retrieve && !meta?.content && !meta?.storageKey && !meta?.taskId && run?.state !== "completed");
    const [edited, setEdited] = useState<CanvasCreationSettings>();
    const [replacement, setReplacement] = useState<{ original: string; value: string }>();
    const prompt = editing && replacement && replacement.original === original ? replacement.value : original;
    const channelStatus = useLocalCreationStatus(provider, editing || busy);
    const { size: ratio, resolution, durationSeconds, modelParams, thinking, voice } = choice;
    const flags = imagePromptOptions(editing && provider === "lovart" ? channelStatus.data : undefined, kind, model, prompt || "");
    const control = useNativeModelSettings({
        provider, kind, enabled: editing, flags, hasFirstFrame: !!firstFrame,
        allowVoice: provider === "libtv" && kind === "audio" && (draft.label === mediaLabels.speech || !!voice),
        settings: (!editing && run) || edited || { model, ratio, resolution, durationSeconds, modelParams, thinking, voice },
        onChange: setEdited,
        onPromptOptionChange: (key, value) => {
            if (original && prompt) setReplacement({ original, value: changeImagePromptOption(prompt, key, value) });
        },
    });
    if (!prompt || meta?.content || meta?.storageKey || meta?.taskId ||
        (run && (run.kind !== kind || run.provider !== provider || (model && model !== run.model) || run.state === "completed"))) return null;
    const channel = kind === "audio" && provider === "google-flow" ? "Flow Music" : externalProviderLabel[provider];
    const modelLabel = run?.modelLabel || (model && localCreationModelLabel(model, channelStatus.data));
    const settings = [channel, modelLabel, (!editing || draft.automatic) && control.summary].filter(Boolean);
    // Later user instructions retire unsubmitted drafts. Existing jobs keep
    // their original ID and can still be checked or confirmed without resubmission.
    if (!latest && !retrieve && !busy) return null;
    const blocked = disabled || meta?.locked || !generation.enabled || (!retrieve && (missingFrame || needsChoice || draft.ambiguous ||
        !!control.error || control.loading || (provider === "pippit" && (!model || control.unavailable)) || (control.voiceInput && !control.settings.voice?.trim()) ||
        (provider === "lovart" && kind === "image" && channelStatus.isLoading)));
    const submit = async () => {
        if (working || blocked || busy) return;
        setWorking(true);
        try {
            if (quote) await generation.confirm(node.id, run);
            else if (retrieve) await generation.resume(node.id, run);
            else await generation.submit(node.id, { ...control.settings, assistantTurnId: draft.turnId,
                modelLabel, provider, kind, firstFrame, referenceResourceId: reference || undefined, request: { prompt } });
        } finally {
            setWorking(false);
        }
    };
    return <section className="canvas-assistant-card chat-native-draft" aria-label={draft.label + (draft.automatic || (busy && draft.direct) ? "生成进度" : "生成确认")}>
        <strong>{node.title || kinds[kind]}</strong>
        <span className="canvas-assistant-meta">{settings.join(" · ")}</span>
        {editing && !draft.automatic && !working && <NativeSettingsButton control={control} />}
        {editing && control.error && <span role="alert">{control.error}</span>}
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
        {!run && !draft.automatic && !images.length && !draft.warning && <span className="canvas-assistant-meta">{missingFrame ? "无法直接传入指定首帧。请使用 Lovart 生成的图片和 Lovart 视频，或在画布调整引用。" :
            firstFrame ? "已关联指定的 Lovart 首帧" : draft.reviewedImage ? "已关联审核通过的参考图" : "将按上方提示词生成，不会把原附件直接传给生成模型。"}</span>}
        {run && <span className="canvas-assistant-meta" role="status">{run.detail || nativeCreationStage(run)}<NativeCreationElapsed run={run} /></span>}
        {draft.automatic?.queueReason && <span className="canvas-assistant-meta" role="status">{draft.automatic.queueReason}</span>}
        {(editing || busy) && <NativeGenerationCost provider={provider} canvasId={canvasId} kind={kind} settings={control.settings} run={busy ? undefined : run} status={channelStatus.data}
            control={control} hasReference={Boolean(firstFrame || reference || needsChoice)} invalid={channelStatus.isError} />}
        <div className="canvas-assistant-card-actions">
            {!draft.automatic && <Button size="small" type="primary" loading={working || busy} disabled={blocked} onClick={submit}>
                {quote ? "确认预计 " + run.confirmationCredits + " 积分" : retrieve ? "核对任务状态" : busy ? "生成中" : "生成" + draft.label}
            </Button>}
            <Button size="small" type="text" onClick={() => onLocate([node.id])}>查看节点</Button>
        </div>
    </section>;
}

export function NativeChatDrafts({ canvasId, turn, drafts, ...props }: DraftProps & { canvasId: string; turn: AssistantTurn; drafts: NativeTurnDrafts }) {
    return drafts.map(draft => <Draft key={draft.node.id + ":" + draft.choice.model} draft={draft} canvasId={canvasId} {...props} latest={props.latest && !turn.proposalsInvalidated}/>);
}
