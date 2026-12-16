import { preferredMediaGeneratorMetadata } from "@/lib/canvas/canvas-generation-config";
import { nodeSizeFromRatio } from "@/lib/canvas/canvas-node-size";
import { createCanvasNode } from "@/lib/canvas/canvas-project-domain";
import { storyboardComposerContent } from "@/lib/canvas/canvas-storyboard-materializer";
import { effectiveConfigForCustomChannels, useConfigStore } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import type { PrevisBundle } from "./outputs-media";
import type { Drafts, Plan } from "./workflow-types";

export type PrevisMaterial = {
    id: string;
    kind: "frame" | "views" | "clip" | "previs";
    shot?: number;
    label: string;
};

export function getPrevisMaterials(sourceId: string, version: string, nodes: CanvasNodeData[]) {
    const assets: PrevisMaterial[] = [];
    for (const node of nodes) {
        const origin = node.metadata?.previsOrigin;
        if (origin?.sourceId !== sourceId || origin.version !== version || !(node.metadata?.storageKey || node.metadata?.content)) continue;
        const { key, shot } = origin;
        if (key !== "frame" && key !== "views" && key !== "clip" && key !== "previs") continue;
        if (node.type !== (key === "clip" || key === "previs" ? CanvasNodeType.Video : CanvasNodeType.Image)) continue;
        assets.push({ id: node.id, kind: key, shot, label: node.title });
    }
    return assets;
}

function stamp(seconds: number) {
    const ms = Math.round(seconds * 1000);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${String(ms % 1000).padStart(3, "0")}`;
}

export function previsSubtitles(plan?: Plan, drafts?: Drafts, captions?: PrevisBundle["subtitles"]) {
    // An empty caption list from the editor means the user cleared the lines.
    const lines = captions ?? drafts?.subtitles.map(s => ({ ...s, text: `${s.speaker}：${s.text}` }))
        ?? plan?.actions.filter(a => a.do === "说话" && a.line).map(a => ({
            start: a.at, end: a.at + a.seconds, text: `${a.who}：${a.line}`,
        })) ?? [];
    return [...lines].sort((a, b) => a.start - b.start)
        .map((s, i) => `${i + 1}\n${stamp(s.start)} --> ${stamp(s.end)}\n${s.text}`).join("\n\n");
}

// A full previs carries burnt-in subtitles. It is context for the director,
// never a direct reference for a clean final shot.
export function resolvePrevisReferences(shot: Drafts["shots"][number], media: PrevisMaterial[], upstream: Set<string>) {
    const sameShot = media.filter(m => m.shot === shot.shot && m.kind !== "previs");
    const ids = new Set<string>();
    for (const ref of shot.references) {
        if (ref.kind === "previs") continue;
        const named = ["character", "scene", "prop"].includes(ref.kind);
        if (named ? !upstream.has(ref.id) : !sameShot.some(m => m.id === ref.id && m.kind === ref.kind)) {
            throw new Error(`第 ${shot.shot} 镜引用已失效或与镜号不符，请重新生成正式提示词`);
        }
        ids.add(ref.id);
    }
    // A prompt may have been written before the user exported the frames.
    if (!sameShot.some(m => ids.has(m.id))) {
        const fallback = sameShot.find(m => m.kind === "clip") || sameShot.find(m => m.kind === "frame");
        if (fallback) ids.add(fallback.id);
    }
    return [...ids];
}

export function makePrevisDraft(drafts: Drafts, shot: Drafts["shots"][number], ids: string[], nodes: CanvasNodeData[]) {
    const config = effectiveConfigForCustomChannels(useConfigStore.getState().config, useUserStore.getState().features.customChannelsEnabled);
    const title = `第${shot.shot}镜 · 正式视频草稿`;
    const size = nodeSizeFromRatio(drafts.format, 520, 292) ?? undefined;
    const metadata = preferredMediaGeneratorMetadata(config, "video", {
        status: "idle", workflowKind: "shot", workflowTitle: title, shotIndex: shot.shot,
        prompt: shot.prompt, composerContent: storyboardComposerContent(shot.prompt, ids, nodes),
        generationMode: "video", seconds: String(shot.seconds), size: drafts.format,
        referenceAssetNodeIds: ids, videoEditOperation: ids.length ? "reference_to_video" : "text_to_video",
    });
    const node = createCanvasNode(CanvasNodeType.Video, { x: 0, y: 0 }, metadata, size);
    return { ...node, title };
}
