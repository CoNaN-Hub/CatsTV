import { expect, test } from "bun:test";
import { availableEditEngines, defaultMark, editPrompt, expansionFrame, type ImageEdit } from "../src/lib/canvas/image-edit";
import { interruptedEdits, trackImageEdit } from "../src/services/image-edit-session";
import { placeEditResults } from "../src/pages/canvas/canvas-image-edit-results";
import { CanvasNodeType, type CanvasNodeData } from "../src/types/canvas";

const edit: ImageEdit = { ...expansionFrame(1376, 768), action: "layers", engine: "tool-local:gemini-web:image:layers", route: { label: "分层", ratio: "16:9" }, limit: 6, marks: [], prompt: "", resolution: 768 };

test("工具只展示可执行的本机模型，不拿弱模型冒充扩图或动画", () => {
    expect(availableEditEngines("智能抠图", [])).toEqual(["edge"]);
    expect(availableEditEngines("智能抠图", ["isnet", "birefnet"])).toEqual(["birefnet", "isnet", "edge"]);
    expect(availableEditEngines("自动分层", ["birefnet-layers"])).toEqual(["birefnet-layers"]);
    expect(availableEditEngines("AI 扩图", ["flux", "lama", "mirror"])).toEqual([]);
    expect(availableEditEngines("动点做图", ["sheet", "separate","flux"])).toEqual([]);
});

test("六张图层独立连回原图，整组避开已占用的区域", () => {
    const source: CanvasNodeData = { id: "teapot", type: CanvasNodeType.Image, title: "茶壶", width: 340, height: 240, position: { x: 0, y: 0 } };
    const occupied = { ...source, id: "other", position: { x: 925, y: 490 } };
    const images = Array.from({ length: 6 }, (_, i) => ({
        label: "layer" + i,
        image: { width: 1376, height: 768, storageKey: "resource:" + i, url: "/images/" + i, bytes: 100, mimeType: "image/png" },
    }));
    const { results, connections } = placeEditResults(source, [source, occupied], edit, images);
    expect(new Set(results.map((n) => n.id)).size).toBe(6);
    expect(connections.map((c) => [c.fromNodeId, c.toNodeId])).toEqual(results.map((n) => [source.id, n.id]));
    results.forEach((n, i) => {
        expect(n.metadata?.storageKey).toBe(images[i].image.storageKey);
        expect(n.metadata?.generatedFromNodeId).toBe(source.id);
        for (const other of [source, occupied, ...results.slice(0, i)]) {
            expect(n.position.x + n.width <= other.position.x || other.position.x + other.width <= n.position.x || n.position.y + n.height <= other.position.y || other.position.y + other.height <= n.position.y).toBe(true);
        }
    });
});

test("宽幅和竖幅预设均包含完整原图", () => {
    for (const ratio of [21 / 9, 1, 9 / 16]) {
        const f = expansionFrame(1376, 768, ratio);
        expect(f.width / f.height).toBeCloseTo(ratio, 2);
        expect(f.left >= 0 && f.top >= 0 && f.left + 1376 <= f.width && f.top + 768 <= f.height).toBe(true);
    }
});

test("动图任务传递每处箭头、圈选和语义指令，分层使用指定上限", () => {
    const marks = [
        { ...defaultMark([0.3, 0.5], "object"), instruction: "摇摆" },
        {
            ...defaultMark([0.9, 0.1], "lasso"),
            path: [
                [0, 0],
                [0, 1],
                [1, 0],
            ] as [number, number][],
            instruction: "旋转",
        },
    ];
    const prompt = editPrompt({ ...edit, action: "animate", marks });
    expect(prompt).toContain("(30%, 50%)");
    expect(prompt).not.toContain("towards");
    expect(prompt).toContain("one continuous");
    expect(editPrompt({ ...edit, action: "animate", marks: [{ ...marks[0], to: [0.4, 0.56] }] })).toContain("towards (40%, 56%)");
    expect(prompt).toContain("(0%, 100%)");
    expect(prompt).toContain("摇摆");
    expect(prompt).toContain("旋转");
    expect(defaultMark([0, 0.4], "area").to).toEqual([0, 0.4]);
    expect(editPrompt({ ...edit, limit: 3 })).toContain("2 to 3");
});

test("刷新后只恢复当前画布及原图的任务，已回填或已换图的任务不再恢复", async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
    const cache = new Map<string, string>();
    const node: CanvasNodeData = { id: "teapot", type: CanvasNodeType.Image, title: "茶壶", position: { x: 0, y: 0 }, width: 300, height: 200, metadata: { storageKey: "resource:tea" } };
    const start = async () => {
        const controller = new AbortController();
        let id = "";
        await expect(
            trackImageEdit("canvas", node, edit, controller.signal, async (key) => {
                id = key!;
                expect(interruptedEdits("canvas", [node])).toEqual([]);
                controller.abort();
                throw new Error("leave");
            }),
        ).rejects.toThrow("leave");
        return id;
    };
    try {
        Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: { getItem: (k: string) => cache.get(k), setItem: (k: string, v: string) => cache.set(k, v), removeItem: (k: string) => cache.delete(k) } });
        const id = await start();
        expect(interruptedEdits("other", [node])).toEqual([]);
        expect(interruptedEdits("canvas", [node]).map((p) => p.id)).toEqual([id]);
        expect(interruptedEdits("canvas", [node])[0].edit).toMatchObject({width: edit.width, left: edit.left, route:edit.route});
        await trackImageEdit("canvas", node, edit, new AbortController().signal, async (key) => expect(key).toBe(id), id);
        expect(interruptedEdits("canvas", [node])).toEqual([]);
        const completed = await start();
        expect(interruptedEdits("canvas", [node, { ...node, id: "out", metadata: { imageEditJobId: completed } }])).toEqual([]);
        await start();
        expect(interruptedEdits("canvas", [{ ...node, metadata: { storageKey: "resource:replacement" } }])).toEqual([]);
        expect(cache.size).toBe(0);
    } finally {
        if (original) Object.defineProperty(globalThis, "sessionStorage", original);
        else Reflect.deleteProperty(globalThis, "sessionStorage");
    }
});
