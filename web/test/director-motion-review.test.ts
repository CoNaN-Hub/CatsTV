import { expect, test } from "bun:test";
import { createDirectorSceneFromTemplate } from "../src/lib/canvas/director/director-templates";
import { buildVoiceCurve, voiceOpening } from "../src/lib/canvas/director/director-dialogue";
import { sampleDirectorPerformance } from "../src/lib/canvas/director/director-performance";
import { applyDirectorPlan, directorAgentPrompt } from "../src/lib/canvas/director/director-agent-plan";
import { runDirectorAgent } from "../src/lib/canvas/director/director-visual-review";
import { reviewDirectorMotion } from "../src/lib/canvas/director/director-motion-review";

const original = applyDirectorPlan(createDirectorSceneFromTemplate("empty", "对话"), {
    objects: [
        { kind: "standard_female", name: "A", position: [-1, 0, 0] },
        { kind: "standard_male", name: "B", position: [1, 0, 0] },
    ],
    camera: { position: [0, 1.5, 3], target: [0, 1.5, 0] },
});
const cameraId = original.cameras[0].id;
const performance = { beats: [{ time: 0, action: "listen", expression: "neutral" },
    { time: 2.2, action: "nod", expression: "smile" }] };

test("an actor alone can enable timed review, while static shots and opt-out retain one still", () => {
    expect(reviewDirectorMotion(original, cameraId).times).toEqual([0]);
    const scene = applyDirectorPlan(original, { updates: [{ index: 0, performance }] }, true);
    expect(reviewDirectorMotion(scene, cameraId, false).times).toEqual([0]);
    const { times, samples, warnings } = reviewDirectorMotion(scene, cameraId);
    const { fps, duration } = scene.shots[0];
    expect(samples).toBe(fps * duration);
    expect(times.length).toBe(6);
    expect(times[0]).toBe(0);
    expect(times.at(-1)).toBe(duration - 1 / fps);
    expect(times).toContain(Math.round(2.55 * fps) / fps);
    expect(warnings).toHaveLength(0);
});

test("a mid-shot axis crossing and immediate return do not escape the motion check", () => {
    const shot = original.shots[0];
    const frame = 1 / shot.fps;
    const scene = applyDirectorPlan(original, { cameraUpdates: [{ index: 0, duration: 10,
        motion: [{ time: 1, position: [0, 1.5, 3] }, { time: 1 + frame, position: [1, 1.5, -3] },
            { time: 1 + 2 * frame, position: [0, 1.5, 3] }],
    }] }, true);
    const report = reviewDirectorMotion(scene, cameraId);
    expect(report.warnings.map(w => w.reason)).toContain("双人对话越轴");
    expect(report.warnings.map(w => w.reason)).toContain("位移突变");
    expect(report.times).toContain(1);
    expect(report.times).toContain(1 + frame);
    expect(report.samples).toBe(shot.fps * 10);
});

test("a single actor action prompts re-capture of all timed camera views, with matching image order", async () => {
    const calls: number[][] = [];
    const result = await runDirectorAgent({
        source: original, instruction: "让演员倾听再点头", selectedIds: [], visual: true, multi: false,
        status: () => {}, check: () => {},
        capture: async (_, ids, times) => {
            calls.push(times);
            return ids.map((id, i) => new Blob([id + "/" + times[i]]));
        },
        generate: async (prompt, frames, first) => {
            if (!first) {
                expect(frames).toHaveLength(1);
                expect(prompt).toContain(calls[1][2].toFixed(2));
                expect(await frames[0].images[3].text()).toBe(cameraId + "/" + calls[1][3]);
            }
            return JSON.stringify({ assessment: "好的", plan: first ? { updates: [{ index: 0, performance }] } : {} });
        },
    });
    expect(calls.map(t => t.length)).toEqual([1, 6]);
    expect(result.frames[0].images.length).toBe(6);
    expect(original.objects[0].performance).toBeUndefined();
});

test("local dialogue follows the playhead, survives beat edits, and stays out of the review prompt", () => {
    const pcm = new Float32Array(16000);
    expect(() => buildVoiceCurve([pcm], 16000, 0, 1)).toThrow();
    pcm.fill(0.4, 1600, 7500);
    const voice = buildVoiceCurve([pcm, pcm.map(x => -x)], 16000, 1, 1.8);
    expect(voice.duration).toBeCloseTo(0.8);
    expect(voiceOpening(voice, 0.9)).toBe(0);
    expect(voiceOpening(voice, 1.25)).toBeGreaterThan(0.95);
    expect(voiceOpening(voice, 1.7)).toBe(0);
    const source = structuredClone(original);
    source.objects[0].performance = { beats: [{ time: 0, action: "pause", expression: "neutral" }], voice };
    const scene = applyDirectorPlan(source, { updates: [{ index: 0, performance }] }, true);
    const actor = scene.objects[0];
    expect(sampleDirectorPerformance(actor, 1.25)?.jaw).toBeGreaterThan(0.7);
    expect(sampleDirectorPerformance(actor, 1.9)?.jaw).toBe(0);
    expect(sampleDirectorPerformance(actor, 1.25)?.jaw).toBeGreaterThan(0.7);
    const prompt = directorAgentPrompt(scene, "检查站位", []);
    expect(prompt).toContain("voiceDriven");
    expect(prompt).not.toContain(JSON.stringify(voice.levels));
});
