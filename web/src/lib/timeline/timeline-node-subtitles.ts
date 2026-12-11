import type { SrtEntry, TimelineClip, TimelineProject } from "@/types/timeline";
import { DEFAULT_SUBTITLE_TRACK_ID } from "./timeline-tracks";
import { getTimelineVisualEndMs } from "./timeline-view";

function nodeMediaClips(timeline: TimelineProject, nodeId: string) {
    return timeline.clips.filter(clip => clip.nodeId === nodeId && !clip.directMedia && (clip.kind === "video" || clip.kind === "audio"));
}

function sourceRange(clip: TimelineClip) {
    const start = clip.sourceStartMs ?? 0;
    return { start, end: start + clip.durationMs };
}

function entriesInSourceRange(entries: SrtEntry[], clip: TimelineClip): SrtEntry[] {
    const { start, end } = sourceRange(clip);
    return entries.map(entry => ({ ...entry, startMs: Math.max(start, entry.startMs), endMs: Math.min(end, entry.endMs), text: entry.text.trim() }))
        .filter(entry => entry.endMs > entry.startMs && entry.text);
}

function entriesOutsideSourceRange(entries: SrtEntry[], clip: TimelineClip): SrtEntry[] {
    const { start, end } = sourceRange(clip);
    return entries.flatMap(entry => [
        { ...entry, endMs: Math.min(start, entry.endMs) },
        { ...entry, startMs: Math.max(end, entry.startMs) },
    ].filter(part => part.endMs > part.startMs));
}

function normalizeSubtitleEntries(entries: SrtEntry[]) {
    const sorted = [...entries].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
    const result: SrtEntry[] = [];
    for (const entry of sorted) {
        const previous = result[result.length - 1];
        if (previous && previous.text === entry.text && entry.startMs <= previous.endMs) {
            previous.endMs = Math.max(previous.endMs, entry.endMs);
        } else {
            result.push({ ...entry, index: result.length + 1 });
        }
    }
    return result;
}

export function replaceNodeTranscription(previous: SrtEntry[], clip: TimelineClip, recognized: SrtEntry[]) {
    const aligned = entriesInSourceRange(recognized, clip);
    if (!aligned.length) return previous;
    return normalizeSubtitleEntries([...entriesOutsideSourceRange(previous, clip), ...aligned]);
}

function captionInSourceTime(caption: TimelineClip, media: TimelineClip): SrtEntry {
    const startMs = caption.startMs - media.startMs + sourceRange(media).start;
    return { index: caption.subtitleEntryIndex ?? 0, startMs, endMs: startMs + caption.durationMs, text: caption.text ?? "" };
}

/** Recover transcripts saved before generated captions were linked to their canvas nodes. */
export function restoreLegacyNodeTranscription(timeline: TimelineProject, nodeId: string, entries: SrtEntry[]) {
    return nodeMediaClips(timeline, nodeId).reduce((current, media) => {
        const legacy = timeline.clips.filter(clip => clip.kind === "subtitle" && clip.nodeId === `transcription:${media.id}`);
        return legacy.length ? replaceNodeTranscription(current, media, legacy.map(caption => captionInSourceTime(caption, media))) : current;
    }, entries);
}

function subtitleClipId(media: TimelineClip, index: number) {
    return `${media.id}:node-subtitle:${index}`;
}

export function syncNodeSubtitlesToTimeline(timeline: TimelineProject, nodeId: string, entries: SrtEntry[]): TimelineProject {
    const mediaClips = nodeMediaClips(timeline, nodeId);
    const legacyIds = new Set(mediaClips.map(clip => `transcription:${clip.id}`));
    const remaining = timeline.clips.filter(clip => clip.kind !== "subtitle" || (clip.nodeId !== nodeId && !legacyIds.has(clip.nodeId)));
    const trackId = timeline.tracks.find(track => track.kind === "subtitle")?.id ?? DEFAULT_SUBTITLE_TRACK_ID;
    const captions = mediaClips.flatMap(media => entriesInSourceRange(entries, media).map((entry): TimelineClip => ({
        id: subtitleClipId(media, entry.index), kind: "subtitle", nodeId, trackId,
        startMs: media.startMs + entry.startMs - sourceRange(media).start,
        durationMs: entry.endMs - entry.startMs, subtitleEntryIndex: entry.index, text: entry.text, title: entry.text,
    })));
    if (!captions.length && remaining.length === timeline.clips.length) return timeline;
    const clips = [...remaining, ...captions];
    return { ...timeline, clips, durationMs: getTimelineVisualEndMs(clips) };
}

/** Take timeline edits back to the node's source clock, preserving captions outside its cuts. */
export function collectTimelineNodeSubtitles(timeline: TimelineProject, nodeId: string, previous: SrtEntry[]) {
    const mediaClips = nodeMediaClips(timeline, nodeId);
    if (!mediaClips.length) return previous;
    const outside = mediaClips.reduce((entries, media) => entriesOutsideSourceRange(entries, media), previous);
    const inside = timeline.clips.flatMap(clip => {
        if (clip.kind !== "subtitle" || clip.nodeId !== nodeId) return [];
        const media = mediaClips.find(item => clip.id === subtitleClipId(item, clip.subtitleEntryIndex ?? 0)) ??
            mediaClips.find(item => clip.startMs >= item.startMs && clip.startMs < item.startMs + item.durationMs);
        return media ? entriesInSourceRange([captionInSourceTime(clip, media)], media) : [];
    });
    return normalizeSubtitleEntries([...outside, ...inside]);
}
