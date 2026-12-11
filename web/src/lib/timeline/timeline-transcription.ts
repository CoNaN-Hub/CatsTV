import { getEditorCommandRegistry } from "./editor-commands";
import type { SrtEntry, TimelineClip, TimelineProject } from "@/types/timeline";

/** Clip source timestamps to the selected cut and place them on the timeline. */
export function applyTimelineTranscription(timeline: TimelineProject, clip: TimelineClip, entries: SrtEntry[]): TimelineProject {
    const sourceStart = clip.sourceStartMs ?? 0;
    const sourceEnd = sourceStart + clip.durationMs;
    const aligned: SrtEntry[] = [];
    for (const { startMs, endMs, text } of entries) {
        const start = Math.max(startMs, sourceStart);
        const end = Math.min(endMs, sourceEnd);
        if (end <= start || !text.trim()) continue;
        aligned.push({ index: aligned.length + 1, startMs: clip.startMs + start - sourceStart, endMs: clip.startMs + end - sourceStart, text });
    }
    if (!aligned.length) return timeline;
    return getEditorCommandRegistry().apply(timeline, {
        op: "rebuildSubtitleClips",
        payload: { nodeId: `transcription:${clip.id}`, entries: aligned },
    });
}

export function timelineSubtitleEntries(timeline: TimelineProject): SrtEntry[] {
    return timeline.clips
        .filter(clip => clip.kind === "subtitle" && clip.text?.trim() && clip.durationMs > 0)
        .sort((a, b) => a.startMs - b.startMs)
        .map((clip, index) => ({ index: index + 1, startMs: clip.startMs, endMs: clip.startMs + clip.durationMs, text: clip.text!.trim() }));
}
