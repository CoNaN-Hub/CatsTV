import { expect, test } from "bun:test";

import { applyTimelineTranscription, timelineSubtitleEntries } from "@/lib/timeline/timeline-transcription";
import { replaceNodeTranscription, restoreLegacyNodeTranscription, syncNodeSubtitlesToTimeline } from "@/lib/timeline/timeline-node-subtitles";
import { createDefaultTracks } from "@/lib/timeline/timeline-tracks";
import type { TimelineClip, TimelineProject } from "@/types/timeline";

test("transcription clips to the selected source range and rerunning replaces that clip's captions", () => {
    const clip: TimelineClip = {
        id: "video-a", kind: "video", nodeId: "video-node", trackId: "video-1",
        startMs: 4000, sourceStartMs: 1000, durationMs: 2000,
    };
    const timeline: TimelineProject = {
        version: 2, tracks: createDefaultTracks(), durationMs: 6000,
        clips: [clip, { id: "previous", kind: "subtitle", nodeId: "some-other-node", trackId: "subtitle-1", startMs: 500, durationMs: 400, text: "已有字幕" }],
    };
    const original = [
        { index: 1, startMs: 0, endMs: 900, text: "已裁掉" },
        { index: 2, startMs: 900, endMs: 1700, text: "第一句" },
        { index: 3, startMs: 2500, endMs: 3300, text: "第二句" },
    ];
    const base = applyTimelineTranscription(timeline, clip, original);
    const small = applyTimelineTranscription(base, clip, original.map(entry => ({ ...entry, text: `${entry.text}更新` })));
    expect(timelineSubtitleEntries(small)).toEqual([
        { index: 1, startMs: 500, endMs: 900, text: "已有字幕" },
        { index: 2, startMs: 4000, endMs: 4700, text: "第一句更新" },
        { index: 3, startMs: 5500, endMs: 6000, text: "第二句更新" },
    ]);
});

test("a linked audio transcript uses source times on the node and replaces obsolete timeline captions", () => {
    const clip: TimelineClip = { id: "cut", kind: "audio", nodeId: "voice", trackId: "audio-1", startMs: 5000, durationMs: 2000, sourceStartMs: 3000 };
    const timeline: TimelineProject = {
        version: 2, tracks: createDefaultTracks(), durationMs: 7000,
        clips: [clip, { id: "legacy", kind: "subtitle", nodeId: "transcription:cut", trackId: "subtitle-1", startMs: 5100, durationMs: 600, text: "旧转写" }],
    };
    const restored = restoreLegacyNodeTranscription(timeline, "voice", []);
    expect(restored).toEqual([{ index: 1, startMs: 3100, endMs: 3700, text: "旧转写" }]);
    const result = [{ index: 1, startMs: 2800, endMs: 4200, text: "新转写" }];
    const nodeEntries = replaceNodeTranscription([...restored, { index: 2, startMs: 5200, endMs: 5400, text: "保留" }], clip, result);
    expect(nodeEntries).toEqual([
        { index: 1, startMs: 3000, endMs: 4200, text: "新转写" },
        { index: 2, startMs: 5200, endMs: 5400, text: "保留" },
    ]);
    const synced = syncNodeSubtitlesToTimeline(timeline, "voice", nodeEntries);
    const reopened = syncNodeSubtitlesToTimeline(synced, "voice", replaceNodeTranscription(nodeEntries, clip, result));
    expect(timelineSubtitleEntries(reopened)).toEqual([{ index: 1, startMs: 5000, endMs: 6200, text: "新转写" }]);
    expect(reopened.clips.find(item => item.kind === "subtitle")?.nodeId).toBe("voice");
});
