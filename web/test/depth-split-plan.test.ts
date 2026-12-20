import { expect, test } from "bun:test";
import { depthSplitPlan, depthTargets, editedCheckpoint, type DepthSettings } from "../src/pages/tools/atelier-native/depth-split-plan";
import type { RasterLayer } from "../src/pages/tools/atelier-native/psd-project";

const settings: DepthSettings = {
    projectId: "first", sourceKey: "upload", modelId: "painter", plannerId: "reader", resolution: "2k", layerCount: 3,
    instructions: "只保留两层前景", native: true,
    targets: depthTargets([
        { name: "自行车", occluded: true, detail: "补出前轮" },
        { name: "花坛", occluded: false },
    ]),
};
const layers: RasterLayer[] = ["背景", "自行车"].map(name => ({
    name, id: name, x: 0, y: 0, width: 4, height: 3, opacity: 1, visible: true, image: new Blob(["pixels"]),
}));

test("清单同时保留遮挡关系和顺序，拒绝含混的标记和重复名称", () => {
    expect(settings.targets[0]).toEqual({ name: "自行车", occluded: true, detail: "补出前轮" });
    expect(() => depthTargets([{ name: "树", occluded: "false" }])).toThrow();
    expect(() => depthTargets([{ name: "车", occluded: false }, { name: " 车", occluded: true }])).toThrow();
    expect(() => depthTargets([{ name: "背景", occluded: false }])).toThrow();
    expect(() => depthTargets([null])).toThrow();
    expect(depthTargets(["小车"])[0].occluded).toBe(false);
});

test("有遮挡时按层生成，续跑只提交缺失层，原始背景与前景直接复用", () => {
    const first = depthSplitPlan(settings);
    expect(first.pending.map(step => step.kind)).toEqual(["background", "complete", "mask"]);
    const checkpoint = { key: first.key, layers };
    const second = depthSplitPlan(settings, checkpoint);
    expect(second.kept[0]).toBe(layers[0]);
    expect(second.kept[1]).toBe(layers[1]);
    expect(second.pending.map(step => step.kind)).toEqual(["mask"]);
    const clear = { ...settings, targets: depthTargets(["小车", "花坛"]) };
    expect(depthSplitPlan(clear).pending.map(step => step.kind)).toEqual(["native"]);
    expect(depthSplitPlan({ ...clear, native: false }).pending.map(step => step.kind)).toEqual(["background", "mask", "mask"]);
});

test("换图、换模型、换项目或修改拆解参数后不能沿用已完成图层", () => {
    const checkpoint = { key: depthSplitPlan(settings).key, layers };
    const changes: Partial<DepthSettings>[] = [
        { projectId: "other" }, { sourceKey: "b" }, { native: false }, { modelId: "c" }, { plannerId: "d" },
        { instructions: "" }, { layerCount: 5 }, { resolution: "4k" }, { targets: [...settings.targets].reverse() },
        { targets: [{ ...settings.targets[0], detail: "补出车把" }, settings.targets[1]] },
    ];
    for (const patch of changes) {
        const next = depthSplitPlan({ ...settings, ...patch }, checkpoint);
        expect(next.kept).toHaveLength(0);
        expect(next.pending[0].kind).toBe("background");
    }
});

test("续跑保留改图像素、名称、位置和顺序，删除、合并和替换图层会使断点失效", () => {
    const checkpoint = { key: depthSplitPlan(settings).key, layers };
    const repaint = { ...layers[1], x: 12, name: "新自行车", image: new Blob(["new pixels"]) };
    const edited = [repaint, layers[0]];
    const updated = editedCheckpoint(checkpoint, layers, edited);
    const resume = depthSplitPlan(settings, updated);
    expect(resume.kept[0]).toBe(repaint);
    expect(resume.kept[1]).toBe(layers[0]);
    expect(resume.pending.map(step => step.kind)).toEqual(["mask"]);
    expect(editedCheckpoint(checkpoint, layers, [layers[0]])).toBeUndefined();
    expect(editedCheckpoint(checkpoint, layers, [{ ...layers[0], id: "merged" }])).toBeUndefined();
    expect(editedCheckpoint(checkpoint, layers, [layers[0], { ...repaint, id: "other" }])).toBeUndefined();
    expect(editedCheckpoint(checkpoint, layers, [layers[0], layers[0]])).toBeUndefined();
    expect(editedCheckpoint(checkpoint, [...layers], edited)).toBeUndefined();
});
