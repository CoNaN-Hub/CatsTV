import { describe, expect, test } from "bun:test";
import { arrangeSequence, sequenceFromInputs, sequenceForPlayback } from "../src/lib/canvas/canvas-sequence";
import { draftTracks } from "../src/services/sequence-draft";
import { getEditorCommandRegistry } from "../src/lib/timeline/editor-commands";
import { CanvasNodeType, type CanvasNodeData } from "../src/types/canvas";

function media(type: CanvasNodeType, durationMs?: number): CanvasNodeData {
    return { id: type, title: type, type, width: 120, height: 80, position: { x: 0, y: 0 }, metadata: { storageKey: "assets/" + type, durationMs } };
}
const image = media(CanvasNodeType.Image);
const video = media(CanvasNodeType.Video, 3029);
const audio = media(CanvasNodeType.Audio, 53000);

describe("canvas sequence", () => {
    test("plays visuals in order with parallel audio, retaining the full editable source", () => {
        const project = sequenceFromInputs([image, audio, video, image, media(CanvasNodeType.Text)]);
        const result = sequenceForPlayback(project);
        expect(result.durationMs).toBe(6029);
        expect(result.clips.map((c) => [c.kind, c.startMs, c.durationMs])).toEqual([
            ["image", 0, 3000],
            ["audio", 0, 6029],
            ["video", 3000, 3029],
        ]);
        expect(project.clips[1].durationMs).toBe(53000);
        expect(sequenceFromInputs([audio], project).durationMs).toBe(53000);
    });
    test("restores split clips including in-points after reconnection and drops disconnected media", () => {
        const initial = sequenceFromInputs([image, video]);
        const split = getEditorCommandRegistry().apply(initial, { op: "splitClip", payload: { id: initial.clips[1].id, splitAtMs: 4000 } });
        const reloaded = sequenceFromInputs([video, audio], JSON.parse(JSON.stringify(split)));
        expect(reloaded.clips.map((c) => [c.nodeId, c.startMs, c.sourceStartMs])).toEqual([
            [video.id, 0, 0],
            [video.id, 1000, 1000],
            [audio.id, 0, 0],
        ]);
        expect(reloaded.durationMs).toBe(3029);
    });
});

test("自动多轨让音频并行、画面连续，分割和重新打开不丢轨道状态", () => {
    const music = { ...audio, id: "music" };
    const input = [image, audio, video, music];
    const layered = arrangeSequence(sequenceFromInputs(input), true);
    expect(layered.clips.map((c) => c.startMs)).toEqual([0, 0, 3000, 0]);
    expect(new Set(layered.clips.map((c) => c.trackId)).size).toBe(4);
    const musicTrack = layered.clips[3].trackId;
    layered.tracks.find((t) => t.id === musicTrack)!.muted = true;
    const split = getEditorCommandRegistry().apply(layered, { op: "splitClip", payload: { id: layered.clips[1].id, splitAtMs: 1000 } });
    const restored = sequenceFromInputs(input, JSON.parse(JSON.stringify(split)));
    expect(restored.tracks.find((t) => t.id === musicTrack)?.muted).toBe(true);
    expect(restored.clips.filter((c) => c.nodeId === audio.id).map((c) => c.startMs)).toEqual([0, 1000]);
    expect(sequenceForPlayback(restored).clips.find((c) => c.nodeId === music.id)?.durationMs).toBe(6029);
    const single = arrangeSequence(restored, false);
    expect(single.clips.find((c) => c.nodeId === music.id)?.startMs).toBe(53000);
    expect(single.clips.find((c) => c.kind === "video")?.startMs).toBe(3000);
});

test("草稿保留轨道静音和原始剪辑点，隐藏的轨道不打包，分割后的片段共用原件", () => {
    const p = arrangeSequence(sequenceFromInputs([image, video, audio]), true);
    p.tracks[0].visible = false;
    p.tracks[2].muted = true;
    const split = getEditorCommandRegistry().apply(p, { op: "splitClip", payload: { id: p.clips[1].id, splitAtMs: 4000 } });
    const { ids, lanes } = draftTracks(arrangeSequence(split));
    expect(ids).toEqual([video.id, audio.id]);
    expect(lanes[0].clips.map((c) => [c.index, c.start, c.length, c.offset])).toEqual([
        [0, 3000, 1000, 0],
        [0, 4000, 2029, 1000],
    ]);
    expect(lanes[1].muted).toBe(true);
    expect(lanes[1].clips[0].length).toBe(6029);
});

test("剪映草稿在片段拆分和重新载入后保留画面变换，不影响其他素材", () => {
    const project = sequenceFromInputs([image, video]);
    const frame = { x: 32, y: -18, sx: 130, sy: 120, angle: 30, fill: false };
    project.clips[1].frame = frame;
    const split = getEditorCommandRegistry().apply(project, { op: "splitClip", payload: { id: project.clips[1].id, splitAtMs: 4000 } });
    const restored = sequenceFromInputs([image, video], JSON.parse(JSON.stringify(split)));
    expect(draftTracks(restored).lanes[0].clips.map((c) => c.frame)).toEqual([undefined, frame, frame]);
});

test("自由移动、分割、存档和重新磁吸使用同一套时间位置", async () => {
    const { positionSequenceClip } = await import("../src/lib/canvas/canvas-sequence");
    const initial = sequenceFromInputs([image, video, audio]);
    const moved = positionSequenceClip(initial, initial.clips[1].id, 4800);
    const split = getEditorCommandRegistry().apply(moved, { op: "splitClip", payload: { id: moved.clips[1].id, splitAtMs: 5000 } });
    const restored = sequenceFromInputs([image, video, audio], JSON.parse(JSON.stringify(split)));
    expect(restored.clips.map((c) => c.startMs)).toEqual([0, 4800, 5000, 0]);
    expect(sequenceForPlayback(restored).durationMs).toBe(7829);
    expect(arrangeSequence({ ...restored, sequenceFree: false }).clips.map((c) => c.startMs)).toEqual([0, 3000, 3200, 0]);
    expect(positionSequenceClip(initial, initial.clips[1].id, 800).clips[1].startMs).toBe(3000);
});
