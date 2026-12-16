import { expect, test } from "bun:test";
import { createCanvasNode } from "@/lib/canvas/canvas-project-domain";
import { adjustPrevisCamera, packWork, previsInputs, sameScene, sceneStats, unpackWork, type Work } from "@/lib/canvas/previs-project";
import { CanvasNodeType } from "@/types/canvas";
import bakery from "../previs/接入用例/面包店-导演计划.json";

function rehearsal(): Work {
    const plan = { ...bakery, version: 1 as const };
    const shots = plan.shots.map(s => ({
        start: s.start, end: s.start + s.seconds,
        frame: { position: { x: 0, y: 1, z: 5 }, target: { x: 0, y: 1, z: 0 } },
        path: [{ x: 0, y: 1, z: 5 }, { x: 1, y: 1, z: 4 }],
    }));
    return {
        document: { version: 1, view: {}, objects: [], cameras: [{ shots }], life: { time: 0, running: false } },
        prepared: { version: 1, plan }, notes: ["初稿"], sampled: 12,
        review: { version: 1, status: "unverified", unchecked: ["等待视觉复核"], issues: [] },
    };
}

test("reopening a compressed portrait project keeps cuts and distinguishes navigation from stage edits", () => {
    const work = rehearsal();
    const restored = unpackWork(packWork(work));
    expect(restored).toEqual(work);
    expect(sceneStats(restored)).toEqual({ shots: 4, seconds: 9, format: "9:16" });
    restored.document.view = { zoom: 2 };
    restored.document.life = { time: 7.8, running: true };
    expect(sameScene(restored.document, work.document)).toBe(true);
    restored.document.objects.push({ id: "new" });
    expect(sameScene(restored.document, work.document)).toBe(false);
    expect(() => unpackWork("900000000.not-a-workspace")).toThrow();
});

test("camera revision translates one moving shot, preserves the approved version, and clears outdated review", () => {
    const work = rehearsal();
    const original = structuredClone(work);
    const next = adjustPrevisCamera(work, 4, [3], "out");
    const shots = next.document.cameras![0].shots!;
    expect(shots.slice(0, 3)).toEqual(original.document.cameras![0].shots!.slice(0, 3));
    expect(shots[3].frame.position.z).toBeCloseTo(6.1);
    expect(shots[3].path![1].z).toBeCloseTo(5.1);
    expect(next.prepared).toEqual(original.prepared);
    expect(next.review).toBeUndefined();
    expect(next.sampled).toBeUndefined();
    expect(work).toEqual(original);
    expect(() => adjustPrevisCamera(work, 3, [3], "in")).toThrow("已锁定");
    work.document.cameras!.push(structuredClone(work.document.cameras![0]));
    expect(() => adjustPrevisCamera(work, 4, [3], "out")).toThrow("交叠");
});

test("only linked inputs supply script, cast, scene and prop references", () => {
    const p = { x: 0, y: 0 };
    const node = createCanvasNode(CanvasNodeType.Previs, p);
    const upstream = [
        createCanvasNode(CanvasNodeType.Text, p, { content: "雨停了。" }),
        createCanvasNode(CanvasNodeType.Text, p, { workflowKind: "character", content: "林姐" }),
        createCanvasNode(CanvasNodeType.Image, p, { workflowKind: "scene", prompt: "面包店", storageKey: "scene" }),
        createCanvasNode(CanvasNodeType.Image, p, { prompt: "牛角包", storageKey: "prop" }),
    ];
    const other = createCanvasNode(CanvasNodeType.Text, p, { content: "另一个剧本" });
    const edges = upstream.map(n => ({id: n.id, fromNodeId: n.id, toNodeId: node.id}));
    const result = previsInputs(node, [node, ...upstream, other], edges);
    expect(result.script).toBe("雨停了。");
    expect(result.refs.map(r => r.split(" · ").at(-1))).toEqual(["林姐", "面包店", "牛角包"]);
    expect(result.images).toEqual(upstream.slice(2));
});
