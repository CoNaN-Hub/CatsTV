import { nanoid } from "nanoid";
import { generationInputFingerprint } from "@/lib/generation-error";
import { findAvailableGenerationGroupPosition } from "@/lib/canvas/canvas-generation-layout";
import { createCanvasNode } from "@/lib/canvas/canvas-project-domain";
import { fitCanvasTextResizeHeight } from "@/lib/canvas/canvas-text-node-layout";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import type { useCanvasDocumentState } from "@/pages/canvas/use-canvas-document-state";
import { ensureCanvasNodeAsset } from "@/services/project-asset-sync";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { getPrevisMaterials, makePrevisDraft, previsSubtitles, resolvePrevisReferences } from "./outputs-drafts";
import { previsMediaNode, type MediaKey, type PrevisBundle } from "./outputs-media";
import type { Drafts, Plan } from "./workflow-types";

export { getPrevisMaterials, type PrevisMaterial } from "./outputs-drafts";
export type { PrevisBundle } from "./outputs-media";

export type PrevisExportOptions = {
    sourceId: string;
    canvasId: string;
    domainProjectId?: string;
    version: string;
    document: Pick<ReturnType<typeof useCanvasDocumentState>, "nodesRef" | "connectionsRef" | "setNodes" | "setConnections">;
    drafts?: Drafts;
    plan?: Plan;
    isCurrent?: () => boolean;
    onProgress?: (done: number, total: number) => void;
};

type Output = {
    key: MediaKey | "script" | "subtitles" | "draft";
    shot?: number;
    text?: string;
    media?: PrevisBundle["overview"];
    draft?: Drafts["shots"][number];
};
type Ready = { node: CanvasNodeData; references: string[] };
const busy = new WeakSet<PrevisExportOptions["document"]["nodesRef"]>();
const identity = (item: { key: string; shot?: number; draftFingerprint?: string }) =>
    `${item.key}/${item.shot || 0}/${item.draftFingerprint || ""}`;

function sourceNode(options: PrevisExportOptions) {
    const source = options.document.nodesRef.current.find(node => node.id === options.sourceId);
    const active = source?.metadata?.previs?.active;
    if (!options.version || (active && active !== options.version) || options.isCurrent?.() === false || source?.type !== CanvasNodeType.Previs) {
        throw new Error("白模工程已变更或移除，请重新打开工程后导出");
    }
    if (source.metadata?.locked) throw new Error("请先解锁白模预演节点");
    return source;
}

function currentExports(options: PrevisExportOptions) {
    return options.document.nodesRef.current.filter(node => {
        const origin = node.metadata?.previsOrigin;
        return origin?.sourceId === options.sourceId && origin.version === options.version;
    });
}

function collectOutputs(options: PrevisExportOptions, bundle?: PrevisBundle) {
    const items: Output[] = [];
    if (bundle) {
        for (const key of ["overview", "sheet", "previs"] as const) {
            if (bundle[key]) items.push({ key, media: bundle[key] });
        }
        if (bundle.script?.trim()) items.push({ key: "script", text: bundle.script });
        bundle.shots.forEach((row, index) => {
            for (const key of ["frame", "views", "clip"] as const) {
                if (row[key]) items.push({ key, shot: index + 1, media: row[key] });
            }
        });
    } else {
        const { drafts } = options;
        if (drafts?.mode !== "draft" || !drafts.shots.length) throw new Error("请先生成正式视频提示词");
        drafts.shots.forEach((draft, i) => {
            if (draft.shot !== i + 1 || !draft.prompt?.trim()) throw new Error(`第 ${i + 1} 镜缺少有效的视频草稿`);
            items.push({ key: "draft", shot: draft.shot, draft });
        });
    }
    if (!bundle || bundle.script || bundle.previs) {
        const text = previsSubtitles(options.plan, options.drafts, bundle?.subtitles);
        if (text) items.push({ key: "subtitles", text });
    }
    return items;
}

function textNode(item: Output) {
    const node = createCanvasNode(CanvasNodeType.Text, { x: 0, y: 0 }, {
        content: item.text, status: "success", workflowKind: "script",
    }, { width: 520, height: 280 });
    return { ...node, title: item.key === "script" ? "白模预演 · 分镜脚本" : "对白字幕 · SRT" };
}

function materialReferences(options: PrevisExportOptions, shot: NonNullable<Output["draft"]>) {
    const { nodesRef, connectionsRef } = options.document;
    const materials = getPrevisMaterials(options.sourceId, options.version, nodesRef.current);
    const incoming = new Set(connectionsRef.current.filter(c => c.toNodeId === options.sourceId).map(c => c.fromNodeId));
    const upstream = new Set(nodesRef.current.filter(n => incoming.has(n.id) && (n.metadata?.storageKey || n.metadata?.content)).map(n => n.id));
    return resolvePrevisReferences(shot, materials, upstream);
}

async function prepareNode(options: PrevisExportOptions, item: Output, signal: AbortSignal): Promise<Ready> {
    const { sourceId, canvasId, domainProjectId, version } = options;
    const { key, shot } = item;
    const references = item.draft ? materialReferences(options, item.draft) : [];
    const node: CanvasNodeData = item.draft
        ? makePrevisDraft(options.drafts!, item.draft, references, options.document.nodesRef.current)
        : item.media ? await previsMediaNode(key as MediaKey, item.media, signal) : textNode(item);
    const draftFingerprint = item.draft ? generationInputFingerprint(item.draft.prompt, references) : undefined;
    node.metadata = { ...node.metadata, previsOrigin: { sourceId, version, key, shot, draftFingerprint }, shotIndex: shot };
    if (!item.draft) {
        sourceNode(options);
        const result = await ensureCanvasNodeAsset({ canvasId, domainProjectId, node, source: "canvas-upload", signal });
        if (!result.confirmed) throw new Error(`「${node.title}」未能写入资源库，请重试导出`);
        node.metadata.assetId = result.assetId;
    }
    return { node, references };
}

// Keep whole-scene outputs in the first column, then one row per shot. Later
// deliveries extend the same layout without moving the user's existing nodes.
function positionOutputs(options: PrevisExportOptions, staged: Ready[]) {
    const source = sourceNode(options);
    const previous = currentExports(options);
    const gap = 92;
    const left = previous.reduce((x, n) => Math.max(x, n.position.x + n.width + gap), source.position.x + source.width + gap);
    const all = staged.map(item => item.node);
    const summary = all.filter(n => !n.metadata?.previsOrigin?.shot);
    const shots = all.filter(n => n.metadata?.previsOrigin?.shot);
    const columns = ["frame", "views", "clip", "draft"].filter(key => shots.some(n => n.metadata?.previsOrigin?.key === key));
    const width = shots.reduce((w, n) => Math.max(w, n.width), 0) + gap;
    const height = shots.reduce((h, n) => Math.max(h, n.height), 0) + gap;
    const start = summary.reduce((w, n) => Math.max(w, n.width + gap), 0);
    let top = 0;
    for (const node of summary) {
        // Allow long scripts and SRT text to expand before checking collisions.
        if (node.type === CanvasNodeType.Text) node.height = fitCanvasTextResizeHeight(node, node.width, node.height);
        node.position = { x: 0, y: top };
        top += node.height + gap;
    }
    const rows = new Map<number, number>();
    for (const node of previous) {
        const shot = node.metadata?.previsOrigin?.shot;
        if (shot && !rows.has(shot)) rows.set(shot, node.position.y - source.position.y);
    }
    let nextTop = 0;
    for (const shot of new Set(shots.map(n => n.metadata!.previsOrigin!.shot!))) {
        const y = Math.max(nextTop, rows.get(shot) ?? (shot - 1) * height);
        rows.set(shot, y);
        nextTop = y + height;
    }
    for (const node of shots) {
        const origin = node.metadata!.previsOrigin!;
        node.position = { x: start + columns.indexOf(origin.key) * width, y: rows.get(origin.shot!)! };
    }
    const group = { width: start + width * columns.length - gap, height: Math.max(top, nextTop) - gap };
    const offset = findAvailableGenerationGroupPosition(options.document.nodesRef.current, { x: left, y: source.position.y }, group);
    for (const node of all) node.position = { x: offset.x + node.position.x, y: offset.y + node.position.y };
}

async function commit(options: PrevisExportOptions, signal: AbortSignal, bundle?: PrevisBundle, onNode?: () => void) {
    const { document, sourceId, onProgress } = options;
    signal.throwIfAborted();
    sourceNode(options);
    if (busy.has(document.nodesRef)) throw new Error("画布正在接收白模预演，请稍后再试");
    busy.add(document.nodesRef);
    try {
        const items = collectOutputs(options, bundle);
        const existing = new Set(currentExports(options).map(n => {
            const origin = n.metadata!.previsOrigin!;
            if (origin.key !== "draft" || origin.draftFingerprint) return identity(origin);
            return identity({ ...origin, draftFingerprint: generationInputFingerprint(n.metadata?.prompt || "", n.metadata?.referenceAssetNodeIds) });
        }));
        const staged: Ready[] = [];
        onProgress?.(0, items.length);
        for (const [index, item] of items.entries()) {
            signal.throwIfAborted();
            sourceNode(options);
            // Different prompts or newly linked media deserve a new draft.
            // Never overwrite a previously edited or submitted video node.
            if (item.draft || !existing.has(identity(item))) {
                const output = await prepareNode(options, item, signal);
                if (!existing.has(identity(output.node.metadata!.previsOrigin!))) staged.push(output);
            }
            signal.throwIfAborted();
            onNode?.();
            onProgress?.(index + 1, items.length);
        }
        signal.throwIfAborted();
        if (!staged.length) return 0;
        positionOutputs(options, staged);
        const liveIds = new Set(document.nodesRef.current.map(n => n.id));
        const connections = [...document.connectionsRef.current];
        for (const { node, references } of staged) {
            for (const fromNodeId of references.length ? references : [sourceId]) {
                if (!liveIds.has(fromNodeId)) throw new Error("导出时参考素材已移除，请重新生成提示词");
                connections.push({ id: nanoid(), fromNodeId, toNodeId: node.id });
            }
        }
        // No canvas mutation occurs until all files and links are ready. Both
        // setters run synchronously so the page records one undoable change.
        document.setNodes([...document.nodesRef.current, ...staged.map(s => s.node)]);
        document.connectionsRef.current = connections;
        document.setConnections(connections);
        return staged.length;
    } finally {
        busy.delete(document.nodesRef);
    }
}

export function createPrevisExport(options: PrevisExportOptions) {
    return {
        check(needs: { image: boolean; video: boolean }) {
            sourceNode(options);
            if (needs.image && !getNodeDefinition(CanvasNodeType.Image)) throw new Error("画布未加载图片节点");
            if (needs.video && !getNodeDefinition(CanvasNodeType.Video)) throw new Error("画布未加载视频节点");
        },
        deliver(bundle: PrevisBundle, signal: AbortSignal, onNode?: () => void) {
            return commit({ ...options }, signal, bundle, onNode);
        },
    };
}

export function exportPrevisDrafts(options: PrevisExportOptions, signal = new AbortController().signal) {
    return commit({ ...options }, signal);
}
