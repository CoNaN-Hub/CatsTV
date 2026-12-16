import { expect, test } from "bun:test";
import { createDirectorSceneFromTemplate } from "../src/lib/canvas/director/director-templates";
import { applyDirectorPlan } from "../src/lib/canvas/director/director-agent-plan";
import { reviewCameraIds, runDirectorAgent } from "../src/lib/canvas/director/director-visual-review";

const actor = { kind: "standard_female", name: "苏遥", position: [-0.8, 0, 0] };
const close = { name: "苏遥近景", position: [1, 1.6, 2], target: [-0.8, 1.5, 0], focalLength: 50 };
const start = createDirectorSceneFromTemplate("empty", "咖啡厅");
const scene = applyDirectorPlan(start, { objects: [actor] });
const reply = (plan: object = {}) => JSON.stringify({ assessment: "检查完毕", plan });
const options: Parameters<typeof runDirectorAgent>[0] = {
    source: scene, instruction: "给苏遥加一个近景", selectedIds: [], visual: true, multi: true,
    status: () => {}, check: () => {},
    capture: async (candidate, ids) => ids.map(id => new Blob([String(candidate.cameras.find(c => c.id === id)?.focalLength)])),
    generate: async () => reply(),
};

test("new angles are actually photographed again after correction without mutating the original", async () => {
    const calls: string[][] = [];
    const snapshot = structuredClone(scene);
    const result = await runDirectorAgent({ ...options, generate: async (prompt, frames, first) => {
        expect(first).toBe(calls.length === 0);
        calls.push(await Promise.all(frames.map(f => f.file.text())));
        expect(prompt).toContain("图1=机位 index 0");
        if (first) return reply({ cameras: [close] });
        expect(prompt).toContain("图2=机位 index 1");
        return calls.length === 2 ? reply({ cameraUpdates: [{ index: 1, focalLength: 45 }] }) : reply();
    } });
    const focal = String(scene.cameras[0].focalLength);
    expect(calls).toEqual([[focal], [focal, "50"], [focal, "45"]]);
    expect(scene).toEqual(snapshot);
    expect(result.scene.shots[1].cameraId).toBe(result.frames[1].cameraId);
    expect(result.scene.cameras[1].focalLength).toBe(45);
    expect(result.notes).toHaveLength(3);
});

test("empty stage is populated first, satisfactory compositions stop early and text-only needs no captures", async () => {
    const calls: number[] = [];
    const result = await runDirectorAgent({ ...options, source: start, generate: async (_, frames, first) => {
        calls.push(frames.length);
        return reply(first ? { objects: [actor] } : { cameraUpdates: [] });
    } });
    expect(calls).toEqual([0, 1]);
    expect(result.scene.objects).toHaveLength(1);
    expect((await runDirectorAgent(options)).scene).toBe(scene);
    const text = await runDirectorAgent({ ...options, visual: false, capture: () => { throw Error("unexpected"); },
        generate: async () => JSON.stringify({ cameras: [close] }) });
    expect(text.frames).toHaveLength(0);
    expect(text.scene.shots).toHaveLength(2);
});

test("invalid reviews, unknown cameras, missing frames or stale drafts abort the whole operation", async () => {
    const original = structuredClone(scene);
    for (const plan of [{ cameras: [close] }, { cameraUpdates: [{ index: 9, focalLength: 40 }] }]) {
        await expect(runDirectorAgent({ ...options, generate: async (_, __, first) => first ? reply({ cameras: [close] }) : reply(plan) })).rejects.toThrow("复检");
    }
    await expect(runDirectorAgent({ ...options, generate: async () => reply({ cameraUpdates: [{ index: 0, focalLength: 30 }] }) })).rejects.toThrow("最终复检");
    await expect(runDirectorAgent({ ...options, capture: async () => [] })).rejects.toThrow("不完整");
    await expect(runDirectorAgent({ ...options, generate: async () => "{}" })).rejects.toThrow("检查结果");
    let stale = false;
    await expect(runDirectorAgent({ ...options, check: () => { if (stale) throw Error("stale"); },
        generate: async () => { stale = true; return reply({ cameras: [close] }); } })).rejects.toThrow("stale");
    expect(scene).toEqual(original);
});

test("review prioritizes active and changed views and refuses to skip an edited angle", () => {
    const staged = applyDirectorPlan(scene, { cameras: Array(6).fill(close) }, true);
    const next = applyDirectorPlan(staged, { cameras: [close] }, true);
    const ids = reviewCameraIds(next, staged);
    expect(ids.length).toBe(7);
    expect(ids[0]).toBe(scene.cameras[0].id);
    expect(ids[1]).toBe(next.cameras.at(-1)!.id);
    expect(() => reviewCameraIds(next, scene)).toThrow("分批");
});
