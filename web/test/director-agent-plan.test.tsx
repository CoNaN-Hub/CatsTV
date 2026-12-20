import { expect, spyOn, test } from "bun:test";
import { App } from "antd";
import { renderToStaticMarkup } from "react-dom/server";

import { createCanvasNode } from "../src/lib/canvas/canvas-project-domain";
import { applyDirectorPlan, decodeDirectorPlan, directorAgentPrompt } from "../src/lib/canvas/director/director-agent-plan";
import { directorFocalLengthToFov } from "../src/lib/canvas/director/director-scene-factory";
import { createDirectorSceneFromTemplate } from "../src/lib/canvas/director/director-templates";
import { resolveDirectorViewFraming } from "../src/lib/canvas/director/director-view-modes";
import { useCanvasDirector } from "../src/pages/canvas/use-canvas-director";
import { createCanvasPageUiStore } from "../src/stores/canvas/use-canvas-page-ui-store";
import { useCanvasStore } from "../src/stores/canvas/use-canvas-store";
import { CanvasNodeType } from "../src/types/canvas";

const plan = {
    objects: [
        { name: "主持人", kind: "standard_female", position: [-1, 0, 0], yaw: 90, pose: "wave" },
        { name: "桌面", kind: "box", position: [0, 0.75, 0], scale: [1, 0.1, 1] },
    ],
    lights: [{ type: "point", name: "主光", color: "#ffaa55", position: [1, 2, 3], intensity: 5 }],
    camera: { position: [0, 1, 5], target: [0, 1, 0], focalLength: 43 },
    aspectRatio: "16:9",
};

const angles = [
    { name: "甲过肩看乙", position: [-2.2, 1.6, 0.75], target: [1, 1.5, 0], focalLength: 50 },
    { name: "乙过肩看甲", position: [2.2, 1.6, 0.75], target: [-1, 1.5, 0], focalLength: 50 },
];

const dialogue = { beats: [
    { time: 0, action: "listen", expression: "thoughtful" },
    { time: 3.5, action: "gesture", expression: "smile", intensity: 0.8 },
    { time: 8.5, action: "pause", expression: "neutral" },
] };

test("shared performance and independently timed camera tracks play through the real view resolver", () => {
    const scene = applyDirectorPlan(createDirectorSceneFromTemplate("empty", "访谈"), {
        ...plan,
        camera: { ...plan.camera, duration: 10, motion: [{ time: 10, position: [0, 1, 3], target: [0, 1.5, 0], focalLength: 50 }] },
        cameras: [{ ...angles[0], motion: [{ time: 10, target: [1, 1.7, 0] }] }, angles[1]],
        objects: [{ ...plan.objects[0], performance: dialogue }],
    });
    expect(scene.shots.map(s => s.duration)).toEqual([10, 10, 10]);
    expect(scene.objects[0].performance).toEqual(dialogue);
    const frame = (index: number, playhead: number) => resolveDirectorViewFraming({
        scene, cameraId: scene.cameras[index].id, mode: "camera", playhead,
    });
    expect(frame(0, 0)?.position).toEqual(plan.camera.position);
    expect(frame(0, 5)?.position).toEqual([0, 1, 4]);
    expect(frame(0, 5)?.target).toEqual([0, 1.25, 0]);
    expect(frame(0, 10)?.fov).toBeCloseTo(directorFocalLengthToFov(50));
    expect(frame(1, 5)?.position).toEqual(angles[0].position);
    expect(frame(1, 5)?.target[1]).toBeCloseTo(1.6);
    expect(frame(2, 5)?.position).toEqual(angles[1].position);
    const context = JSON.parse(directorAgentPrompt(scene, "复检运镜", []).split("已有场景 ")[1].split("\n")[0]);
    expect(context.objects[0].performance).toEqual(dialogue);
    expect(context.cameras[0]).toMatchObject({ duration: 10, editable: true, motion: [{ time: 10, position: [0, 1, 3] }] });
});

test("visual corrections shift a persisted camera path and retain manual edits and locks", () => {
    const original = applyDirectorPlan(createDirectorSceneFromTemplate("empty", "访谈"), plan);
    const staged = applyDirectorPlan(original, {
        updates: [{ index: 0, pose: "stand", performance: dialogue }],
        cameraUpdates: [{ index: 0, duration: 10, motion: [{ time: 0, position: [1, 1, 6] }, { time: 10, position: [1, 1, 4] }] }],
    }, true);
    expect(original.cameras[0].keyframes).toHaveLength(0);
    expect(original.objects[0].performance).toBeUndefined();
    expect(staged.objects[0].performance).toEqual(dialogue);
    const corrected = applyDirectorPlan(JSON.parse(JSON.stringify(staged)), {
        cameraUpdates: [{ index: 0, duration: 12, position: [1, 1.5, 6], target: [0, 1.25, 0], focalLength: 55 }],
    }, true);
    expect(corrected.cameras[0].keyframes.map(k => k.time)).toEqual([0, 12]);
    const result = resolveDirectorViewFraming({ scene: corrected, mode: "camera", playhead: 6 });
    expect(result?.position).toEqual([1, 1.5, 5]);
    expect(result?.target).toEqual([0, 1.25, 0]);
    expect(result?.fov).toBeCloseTo(directorFocalLengthToFov(55));
    const freeze = { cameraUpdates: [{ index: 0, motion: "static" }] };
    expect(applyDirectorPlan(corrected, freeze, true).cameras[0].keyframes).toHaveLength(0);
    corrected.cameras[0].locked = true;
    expect(() => applyDirectorPlan(corrected, freeze, true)).toThrow();
    corrected.cameras[0].locked = false;
    corrected.cameras[0].keyframes[1].target = [1, 2, 3];
    expect(() => applyDirectorPlan(corrected, freeze, true)).toThrow();
    expect(corrected.cameras[0].keyframes[1].target).toEqual([1, 2, 3]);
});

test("invalid acting beats, degenerate camera travel and manual skeletal controls abort atomically", () => {
    const scene = applyDirectorPlan(createDirectorSceneFromTemplate("empty", "访谈"), plan);
    const beat = dialogue.beats[0];
    for (const beats of [[beat, beat], [{ ...beat, time: 6 }], [{ ...beat, intensity: 2 }], [{ ...beat, expression: "bad" }]]) {
        expect(() => applyDirectorPlan(scene, { updates: [{ index: 0, performance: { beats } }] }, true)).toThrow();
    }
    const end = { time: 5, position: [0, 1, 4] };
    for (const motion of [[end, end], [{ ...end, time: 6 }], [{ ...end, position: [0, 1, -1] }], [{ time: 2 }]]) {
        expect(() => applyDirectorPlan(scene, {
            updates: [{ index: 0, pose: "stand" }], cameraUpdates: [{ index: 0, motion }],
        }, true)).toThrow();
        expect(scene.objects[0].pose).toBe("wave");
    }
    scene.objects[0].boneOverrides = { head: [0, 0, 0, 1] };
    expect(() => applyDirectorPlan(scene, { updates: [{ index: 0, pose: "stand" }] }, true)).toThrow();
});

test("retiming a legacy lens and changing focal length preserves the effective motion start", () => {
    const scene = createDirectorSceneFromTemplate("empty", "旧场景");
    scene.cameras[0].fov = 50;
    scene.cameras[0].focalLength = 35;
    const moving = applyDirectorPlan(scene, { cameraUpdates: [
        { index: 0, motion: [{ time: 5, position: [1, 2, 3] }] },
    ] }, true);
    const adjusted = applyDirectorPlan(moving, { cameraUpdates: [
        { index: 0, duration: 3.2, focalLength: 50 },
    ] }, true);
    expect(adjusted.cameras[0].keyframes[1].time).toBe(3.2);
    expect(resolveDirectorViewFraming({ scene: adjusted, mode: "camera", playhead: 0 })?.fov)
        .toBeCloseTo(directorFocalLengthToFov(50));
});

test("opening a Chat director node materializes its plan only once, keeping subsequent manual edits", () => {
    const store = useCanvasStore.getState();
    const projectId = store.createProject("director plan");
    const node = createCanvasNode(CanvasNodeType.Director, { x: 0, y: 0 }, {
        workflowKind: "shot", workflowTitle: "访谈", workflowDescription: "在桌前挥手",
        directorPlan: { ...plan, camera: undefined, cameras: [{ ...plan.camera, name: "双人全景" }, ...angles] },
    });
    const nodesRef = { current: [node] };
    const scenes = () => useCanvasStore.getState().projects.find(p => p.id === projectId)!.directorScenes!;
    const pageUi = createCanvasPageUiStore();
    let actions!: ReturnType<typeof useCanvasDirector>;
    let opened = "";
    const app = spyOn(App, "useApp").mockReturnValue({ message: {} } as ReturnType<typeof App.useApp>);
    function Harness() {
        actions = useCanvasDirector({
            pageUi, projectId, nodesRef, directorNodeId: null, directorScenes: [],
            connectionsRef: { current: [] }, getCanvasCenter: () => ({ x: 0, y: 0 }),
            setNodes: next => { nodesRef.current = typeof next === "function" ? next(nodesRef.current) : next; },
            setConnections: () => {}, setDirectorNodeId: value => { opened = String(value); },
            updateProject: store.updateProject,
        });
        return null;
    }
    try {
        renderToStaticMarkup(<Harness />);
        actions.openDirectorWorkbench(node.id);
        expect(opened).toBe(node.id);
        const scene = scenes()[0];
        expect(nodesRef.current[0].metadata?.directorSceneId).toBe(scene.id);
        expect(nodesRef.current[0].metadata?.directorPlan).toBeUndefined();
        expect(nodesRef.current[0].metadata?.directorShotId).toBe(scene.shots[0].id);
        expect(scene.activeShotId).toBe(scene.shots[0].id);
        expect(scene.shots.map(s => s.name)).toEqual(["双人全景", "甲过肩看乙", "乙过肩看甲"]);
        expect(scene.shots.map(s => s.cameraId)).toEqual(scene.cameras.map(c => c.id));
        expect(scene.shots[0].prompt).toBe("在桌前挥手");
        expect(scene.objects[0]).toMatchObject({ kind: "actor", pose: "wave", transform: { rotation: [0, Math.PI / 2, 0] } });
        expect(scene.lights.map(l => l.name)).toEqual(["主光"]);
        expect(scene.cameras.find(c => c.id === scene.shots[0].cameraId)).toMatchObject({ focusDistance: 5, fov: directorFocalLengthToFov(43) });
        actions.saveDirectorScene({ ...scene, objects: scene.objects.slice(1), activeShotId: scene.shots[1].id });
        actions.openDirectorWorkbench(node.id);
        expect(scenes()).toHaveLength(1);
        expect(scenes()[0].objects.map(o => o.name)).toEqual(["桌面"]);
        expect(scenes()[0].activeShotId).toBe(scene.shots[1].id);
        expect(scenes()[0].shots).toEqual(scene.shots);
    } finally {
        app.mockRestore();
        useCanvasStore.setState(state => ({ projects: state.projects.filter(p => p.id !== projectId) }));
    }
});

test("new coverage keeps existing captures and independent shot bindings through indexed adjustments", () => {
    const scene = applyDirectorPlan(createDirectorSceneFromTemplate("empty", "咖啡馆"), plan);
    const shot = scene.shots[0];
    shot.previewNodeId = "existing-preview";
    shot.screenshots = [{ id: "still", name: "主摄", storageKey: "s1", url: "still.jpg", width: 1280, height: 720, createdAt: scene.createdAt }];
    const staged = applyDirectorPlan(scene, { cameras: angles }, true);
    expect(scene.cameras).toHaveLength(1);
    expect(scene.shots).toHaveLength(1);
    expect(staged.cameras[0]).toBe(scene.cameras[0]);
    expect(staged.shots[0]).toBe(shot);
    expect(staged.activeShotId).toBe(shot.id);
    expect(new Set(staged.shots.map(s => s.id)).size).toBe(3);
    expect(new Set(staged.shots.map(s => s.cameraId)).size).toBe(3);
    expect(staged.shots.map(s => s.cameraId)).toEqual(staged.cameras.map(c => c.id));
    for (const added of staged.shots.slice(1)) {
        expect(added.screenshots).toBeUndefined();
        expect(added.previewNodeId).toBeUndefined();
    }
    staged.cameras[2].focusDistance = 2.5;
    const revised = applyDirectorPlan(staged, {
        camera: { ...plan.camera, focalLength: 35 },
        cameraUpdates: [{ index: 2, focalLength: 55 }, { index: 1, position: [-2, 1.5, 0] }],
    }, true);
    expect(revised.shots).toEqual(staged.shots);
    expect(revised.cameras.map(c => c.id)).toEqual(staged.cameras.map(c => c.id));
    expect(revised.cameras[0].focalLength).toBe(35);
    expect(revised.cameras[1]).toMatchObject({ target: angles[0].target, focusDistance: 3, focalLength: 50 });
    expect(revised.cameras[2]).toMatchObject({ transform: { position: angles[1].position }, focusDistance: 2.5, focalLength: 55, fov: directorFocalLengthToFov(55) });
    expect(staged.cameras[2].focalLength).toBe(50);
});

test("camera edits reject protected, ambiguous or invalid targets without a partial commit", () => {
    const scene = applyDirectorPlan(createDirectorSceneFromTemplate("empty", "咖啡馆"), { ...plan, cameras: angles });
    scene.cameras[1].followObjectId = scene.objects[0].id;
    scene.shots.push({ ...scene.shots[2], id: "other" });
    const before = JSON.stringify(scene);
    const edit = { index: 0, focalLength: 32 };
    for (const bad of [
        { cameraUpdates: [edit, { ...edit, index: 1 }] }, { cameraUpdates: [{ ...edit, index: 2 }] },
        { cameraUpdates: [edit, edit] }, { cameraUpdates: [edit], camera: plan.camera },
        { cameraUpdates: [{ index: 0 }] }, { cameraUpdates: [{ index: 0, target: plan.camera.position }] },
        { cameraUpdates: [{ ...edit, index: 3 }], cameras: angles },
        { cameras: Array(7).fill(angles[0]) }, { cameras: [plan.camera] }, { cameras: [{ ...angles[0], id: "injected" }] },
    ]) expect(() => applyDirectorPlan(scene, bad, true)).toThrow();
    expect(() => applyDirectorPlan(scene, { cameraUpdates: [edit] })).toThrow();
    expect(JSON.stringify(scene)).toBe(before);
    const prompt = directorAgentPrompt(scene, "调整主机位", [scene.cameras[2].id]);
    const context = JSON.parse(prompt.split("已有场景 ")[1].split("\n")[0]);
    expect(context.cameras).toMatchObject([
        { index: 0, active: true, editable: true }, { index: 1, editable: false }, { index: 2, editable: false, selected: true },
    ]);
    expect(prompt).not.toContain(scene.objects[0].id);
    scene.cameras[0].keyframes.push({ id: "start", time: 0, transform: scene.cameras[0].transform });
    expect(() => applyDirectorPlan(scene, { cameraUpdates: [edit] }, true)).toThrow();
});

test("large scene requests keep selected objects and valid JSON within the local channel limit", () => {
    const scene = applyDirectorPlan(createDirectorSceneFromTemplate("empty", "访谈"), plan);
    scene.objects = Array.from({ length: 500 }, (_, i) => ({ ...scene.objects[1], id: String(i), name: "茶杯".repeat(40) }));
    for (let i = 1; i < 80; i++) scene.cameras.push({ ...scene.cameras[0], id: "angle" + i, name: "特写".repeat(40) });
    const prompt = directorAgentPrompt(scene, "移到右侧", ["499", "angle3"]);
    expect(new TextEncoder().encode(prompt).length).toBeLessThanOrEqual(25_000);
    const context = JSON.parse(prompt.split("已有场景 ")[1].split("\n")[0]);
    expect(context.objects[0]).toMatchObject({ index: 499, selected: true });
    expect(context.cameras[0]).toMatchObject({ index: 0, active: true });
    expect(context.cameras[1]).toMatchObject({ index: 3, selected: true });
    expect(context.cameras.at(-1).index).toBe(79);
    expect(context.total).toBe(500);
    const next = applyDirectorPlan(scene, { lightUpdates: [{ index: 0, intensity: 3 }] }, true);
    expect(next.lights).toHaveLength(1);
    expect(next.lights[0]).toMatchObject({ id: scene.lights[0].id, intensity: 3 });
    expect(scene.lights[0].intensity).toBe(5);
});

test("invalid staging never partly edits or imports asset URLs, locked objects or locked cameras", () => {
    const scene = applyDirectorPlan(createDirectorSceneFromTemplate("empty", "测试"), decodeDirectorPlan("```json\n" + JSON.stringify(plan) + "\n```"));
    scene.objects[0].locked = true;
    scene.objects[0].url = "private-model.glb";
    scene.cameras[0].locked = true;
    const before = JSON.stringify(scene);
    for (const bad of [
        { updates: [{ index: 1, color: "#00ff00" }, { index: 0, yaw: 90 }] },
        { objects: [{ ...plan.objects[0], url: "http://example.com/model.glb" }] },
        { objects: Array(49).fill(plan.objects[1]) },
        { updates: [{ index: 1, pose: "wave" }] },
        { cameraUpdates: [{ index: 0, target: [1, 1, 0] }] },
        { camera: { ...plan.camera, target: plan.camera.position } }, {},
    ]) expect(() => applyDirectorPlan(scene, bad, true)).toThrow();
    expect(directorAgentPrompt(scene, "向右移", [scene.objects[1].id])).not.toContain("private-model.glb");
    const next = applyDirectorPlan(scene, { camera: { ...plan.camera, focalLength: 50 } }, true);
    expect(next.shots[0].cameraId).not.toBe(scene.shots[0].cameraId);
    expect(next.cameras[0]).toBe(scene.cameras[0]);
    expect(JSON.stringify(scene)).toBe(before);
});
