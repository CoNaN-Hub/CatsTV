import { describe, expect, test } from "bun:test";

import { derivedResultPosition, placeNewResultGroup, canGenerateImageInPlace, canGenerateMediaInPlace, canGenerateTextInPlace, findAvailableGenerationGroupPosition, generationFailureNodeStatus, imageGenerationGroupSize, planTextGenerationTargets } from "../src/lib/canvas/canvas-generation-layout";
import { CanvasNodeType, type CanvasNodeData } from "../src/types/canvas";

function node(id: string, x: number, y: number, width = 340, height = 240): CanvasNodeData {
    return { id, type: CanvasNodeType.Image, title: id, position: { x, y }, width, height };
}

describe("findAvailableGenerationGroupPosition", () => {
    test("首选位置没有占用时保持原坐标", () => {
        expect(findAvailableGenerationGroupPosition([node("source", 0, 0)], { x: 436, y: 0 }, { width: 340, height: 240 })).toEqual({ x: 436, y: 0 });
    });

    test("右侧已有节点时选择距离更短的下方空位", () => {
        expect(findAvailableGenerationGroupPosition([node("occupied", 436, 0)], { x: 436, y: 0 }, { width: 340, height: 240 })).toEqual({ x: 436, y: 276 });
    });

    test("纵向大节点遮挡时改为向右避让", () => {
        expect(findAvailableGenerationGroupPosition([node("occupied", 436, 0, 340, 900)], { x: 436, y: 0 }, { width: 340, height: 240 })).toEqual({ x: 812, y: 0 });
    });

    test("按完整批次范围检测碰撞", () => {
        const groupSize = imageGenerationGroupSize({ width: 340, height: 240 }, { width: 340, height: 240 }, 4);
        expect(groupSize).toEqual({ width: 1176, height: 564 });
        expect(findAvailableGenerationGroupPosition([node("child-area", 900, 0)], { x: 436, y: 0 }, groupSize)).toEqual({ x: 436, y: 276 });
    });
});

describe("canGenerateImageInPlace", () => {
    test("重生成失败时保留已有结果的成功状态", () => {
        expect(generationFailureNodeStatus(true)).toBe("success");
        expect(generationFailureNodeStatus(false)).toBe("error");
    });

    test("生成器首次生成和再生成都复用原节点", () => {
        expect(canGenerateImageInPlace(node("empty", 0, 0))).toBe(true);
        expect(canGenerateImageInPlace({ ...node("generator", 0, 0), metadata: { nodeRole: "generator" } })).toBe(true);
        expect(canGenerateImageInPlace({ ...node("generator-result", 0, 0), metadata: { nodeRole: "generator", content: "image-url" } })).toBe(true);
        expect(canGenerateImageInPlace({ ...node("generated-result", 0, 0), metadata: { nodeRole: "result", resultOrigin: "generated", generationType: "generation", prompt: "revise", content: "image-url" } })).toBe(true);
        expect(canGenerateImageInPlace({ ...node("result", 0, 0), metadata: { content: "image-url" } })).toBe(false);
        expect(canGenerateImageInPlace({ ...node("derived-result", 0, 0), metadata: { nodeRole: "result", resultOrigin: "derived", prompt: "source", content: "image-url" } })).toBe(false);
        expect(canGenerateImageInPlace({ ...node("copy", 0, 0), metadata: { nodeRole: "result", content: "image-url", generationResultPlacement: "replace-node" } })).toBe(true);
        expect(canGenerateImageInPlace({ ...node("copy", 0, 0), metadata: { content: "image-url", generationResultPlacement: "new-version", copiedFromNodeId: "source" } })).toBe(false);
        expect(canGenerateImageInPlace({ ...node("text", 0, 0), type: CanvasNodeType.Text })).toBe(false);
    });

    test("文本生成器在有无结果时都复用原节点", () => {
        const text = { ...node("text", 0, 0), type: CanvasNodeType.Text };
        expect(canGenerateTextInPlace(text)).toBe(true);
        expect(canGenerateTextInPlace({ ...text, metadata: { content: "旧文本", prompt: "改写" } })).toBe(true);
        expect(canGenerateTextInPlace({ ...text, type: CanvasNodeType.Config })).toBe(false);
    });

    test("重写已有文本时仍把成功结果落回原文本节点", () => {
        const plan = planTextGenerationTargets({
            nodeId: "text-source",
            sourceNode: { ...node("text-source", 0, 0), type: CanvasNodeType.Text, metadata: { content: "旧正文" } },
            isConfigNode: false,
            count: 1,
            createId: () => "unexpected-child",
        });

        expect(plan).toEqual({ generateInPlace: true, targetIds: ["text-source"], childIds: [] });
    });

    test("文本批量生成将首个结果替换原节点，其余结果使用新节点", () => {
        const plan = planTextGenerationTargets({ nodeId: "text-source", sourceNode: { ...node("text-source", 0, 0), type: CanvasNodeType.Text }, isConfigNode: false, count: 3, createId: (() => { let id = 0; return () => `child-${++id}`; })() });

        expect(plan).toEqual({ generateInPlace: true, targetIds: ["text-source", "child-1", "child-2"], childIds: ["child-1", "child-2"] });
    });

    test("视频复制节点与图片使用相同的结果落点规则", () => {
        const video = { ...node("video-copy", 0, 0), type: CanvasNodeType.Video, metadata: { content: "video-url", generationResultPlacement: "replace-node" as const } };
        expect(canGenerateMediaInPlace(video, CanvasNodeType.Video)).toBe(true);
        expect(canGenerateMediaInPlace({ ...video, metadata: { ...video.metadata, generationResultPlacement: "new-version" } }, CanvasNodeType.Video)).toBe(false);
    });
});

function separated(a: CanvasNodeData, b: CanvasNodeData) {
    return a.position.x + a.width + 36 <= b.position.x || b.position.x + b.width + 36 <= a.position.x
        || a.position.y + a.height + 36 <= b.position.y || b.position.y + b.height + 36 <= a.position.y;
}

describe("new automatic canvas outputs", () => {
    test("consecutive mixed-size jobs reserve pending positions without changing existing overlaps", () => {
        const source = node("source", 35, -120, 800, 450);
        const old = [source, { ...node("locked", 931, -120, 640, 450), metadata: { locked: true } }, node("manual", 931, -120)];
        const snapshot = structuredClone(old);
        const nodes = [...old];
        for (let i = 0; i < 12; i++) {
            const result = node("result-" + i, 0, 0, i % 2 ? 160 : 800, i % 2 ? 580 : 450);
            result.metadata = { status: "loading" };
            result.position = derivedResultPosition(nodes, source, result);
            expect(nodes.every(other => separated(result, other))).toBe(true);
            nodes.push(result);
        }
        expect(old).toEqual(snapshot);
    });

    test("use the live source after a move and skip a hidden batch member", () => {
        const source = node("source", 0, 0);
        const moved = { ...source, position: { x: 400, y: -10 }, width: 500 };
        const hidden = { ...node("hidden", 996, -10), metadata: { batchRootId: "source" } };
        expect(derivedResultPosition([moved, hidden], source, source)).toEqual({ x: 996, y: -10 });
        expect(derivedResultPosition([{ ...moved, metadata: { imageBatchExpanded: true } }, hidden], source, source)).not.toEqual(hidden.position);
    });

    test("returned layers use actual sizes, preserve order and avoid an obstacle under the last cell", () => {
        const group = [node("a", 10, 50), node("b", 390, 50, 650, 300), node("c", 10, 350), node("d", 390, 350, 720, 410)];
        const occupied = [node("under-d", 1340, 800)];
        const placed = placeNewResultGroup(occupied, group, 2);
        expect(placed.map(card => card.id)).toEqual(["a", "b", "c", "d"]);
        expect(placed[0].position.x).toEqual(placed[2].position.x);
        expect(placed[2].position.y).toEqual(placed[3].position.y);
        placed.forEach((card, index) => expect([...occupied, ...placed.slice(0, index)].every(other => separated(card, other))).toBe(true));
        expect(group[0].position).toEqual({ x: 10, y: 50 });
    });

    test("explicit groups, locked nodes and existing results keep their coordinates", () => {
        const existing = node("old", 0, 0);
        const fresh = node("new", 0, 0);
        for (const protectedCard of [existing, { ...fresh, parentId: "frame" }, { ...fresh, metadata: { locked: true } }]) {
            const original = [protectedCard, node("second", 0, 0)];
            expect(placeNewResultGroup([existing], original, 2)).toBe(original);
        }
    });
});
