import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import type { TimelineClip, TimelineProject } from "@/types/timeline";
import { createDefaultTracks, DEFAULT_AUDIO_TRACK_ID, DEFAULT_VIDEO_TRACK_ID } from "@/lib/timeline/timeline-tracks";

export function sequenceSource(node: CanvasNodeData) {
    return (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio) && Boolean(node.metadata?.storageKey || node.metadata?.content);
}

// Edits belong to the sequence, never to the original media. Keep split clips together
// across reloads, and only append newly connected inputs.
export function sequenceFromInputs(inputs: CanvasNodeData[], saved?: TimelineProject, durations: Record<string, number> = {}): TimelineProject {
    const sources = inputs.filter(sequenceSource);
    const clips = (saved?.clips ?? []).filter((c) => sources.some((s) => s.id === c.nodeId));
    for (const source of sources) {
        if (clips.some((c) => c.nodeId === source.id)) continue;
        const kind = source.type === CanvasNodeType.Audio ? "audio" : source.type === CanvasNodeType.Video ? "video" : "image";
        const durationMs = kind === "image" ? 3000 : durations[source.id] || source.metadata?.durationMs || 3000;
        clips.push({
            id: "clip-" + source.id,
            kind,
            nodeId: source.id,
            title: source.title,
            trackId: kind === "audio" ? DEFAULT_AUDIO_TRACK_ID : DEFAULT_VIDEO_TRACK_ID,
            startMs: 0,
            durationMs,
            sourceStartMs: 0,
            sourceDurationMs: durationMs,
            volume: 1,
        });
    }
    return arrangeSequence({
        version: 2,
        ...(saved?.sequenceFree ? { sequenceFree: true } : {}),
        tracks: saved?.tracks ?? createDefaultTracks(),
        clips,
        durationMs: 0,
        output: saved?.output ?? { width: 1280, height: 720, fps: 30, burnSubtitles: false },
    });
}

const lanePrefix = "sequence-source-";
export function hasSourceTracks(project: TimelineProject) {
    return project.tracks.some((t) => t.id.startsWith(lanePrefix));
}

// Visual cuts keep their order. Distinct audio sources mix in parallel, while
// split pieces of the same recording stay consecutive on that source's lane.
export function arrangeSequence(project: TimelineProject, multi = hasSourceTracks(project)): TimelineProject {
    const tracks: TimelineProject["tracks"] = [];
    const previous = new Map(project.tracks.map((t) => [t.id, t]));
    const ends = new Map<string, number>();
    let visual = 0,
        audio = 0;
    const clips = project.clips.map((clip) => {
        const sound = clip.kind === "audio";
        const kind = sound ? "audio" : "video";
        const trackId = multi ? lanePrefix + clip.nodeId : sound ? DEFAULT_AUDIO_TRACK_ID : DEFAULT_VIDEO_TRACK_ID;
        if (multi && !ends.has(trackId)) {
            const prior = previous.get(trackId) || previous.get(clip.trackId);
            const number = tracks.filter((t) => t.kind === kind).length + 1;
            tracks.push({ ...prior, kind, id: trackId, label: (sound ? "音频 " : "画面 ") + number, order: tracks.length });
        }
        const packed = sound ? ends.get(trackId) || 0 : visual;
        const startMs = project.sequenceFree ? Math.max(packed, clip.startMs) : packed;
        const endMs = startMs + clip.durationMs;
        ends.set(trackId, endMs);
        if (sound) audio = Math.max(audio, endMs);
        else visual = endMs;
        return { ...clip, trackId, startMs };
    });
    const rows =
        multi && tracks.length
            ? [...tracks.filter((t) => t.kind === "video"), ...tracks.filter((t) => t.kind === "audio"), ...project.tracks.filter((t) => t.kind === "subtitle")].map((t, order) => ({ ...t, order }))
            : hasSourceTracks(project)
              ? createDefaultTracks()
              : project.tracks;
    return { ...project, tracks: rows, clips, durationMs: visual || audio };
}

export function sequenceForPlayback(project: TimelineProject): TimelineProject {
    const clips: TimelineClip[] = [];
    for (const c of project.clips) {
        if (c.startMs >= project.durationMs) continue;
        clips.push({ ...c, durationMs: Math.min(c.durationMs, project.durationMs - c.startMs) });
    }
    return { ...project, clips };
}

// Free positioning preserves gaps and the in-point. Visual lanes share the
// renderer’s single picture stream, while audio lanes can play concurrently.
export function positionSequenceClip(project: TimelineProject, id: string, ms: number) {
    const clip = project.clips.find((c) => c.id === id);
    if (!clip || !Number.isFinite(ms)) return project;
    const moving = { ...clip, startMs: Math.max(0, Math.min(86400000, Math.round(ms))) };
    const sameLane = (c: TimelineClip) => (moving.kind === "audio" ? c.trackId === moving.trackId : c.kind !== "audio");
    const lane = project.clips.filter((c) => c !== clip && sameLane(c));
    const next = lane.findIndex((c) => c.startMs >= moving.startMs);
    lane.splice(next < 0 ? lane.length : next, 0, moving);
    let index = 0;
    const clips = project.clips.map((c) => (sameLane(c) ? lane[index++] : c));
    return arrangeSequence({ ...project, sequenceFree: true, clips });
}
