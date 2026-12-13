import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import type { TimelineProject } from "@/types/timeline";
import { sequenceForPlayback } from "./canvas-sequence";

export type SequenceOutput = { node: CanvasNodeData; timeline: TimelineProject; download?: boolean };

export async function renderSequence(sequence: SequenceOutput, nodes: CanvasNodeData[], progress: (percent: number) => void) {
    const timeline = sequenceForPlayback(sequence.timeline);
    if (!timeline.clips.some((c) => c.kind !== "audio" && timeline.tracks.some((t) => t.id === c.trackId && t.visible !== false)))
        throw new Error("请添加图片或视频并显示视频轨道");
    const sources = nodes.map((node, index) => {
        const clip = timeline.clips.find((c) => c.nodeId === node.id);
        const ext = node.type === CanvasNodeType.Image ? ".png" : node.type === CanvasNodeType.Video ? ".mp4" : ".mp3";
        return {
            nodeId: node.id,
            fileName: "input-" + index + ext,
            durationMs: clip?.sourceDurationMs ?? 0,
            storageKey: node.metadata?.storageKey,
            url: node.metadata?.content,
        };
    });
    const { exportTimelineToMp4 } = await import("@/lib/timeline/timeline-export");
    return exportTimelineToMp4(timeline, sources, { context: timeline.output, onProgress: (p) => progress(p.percent) });
}
