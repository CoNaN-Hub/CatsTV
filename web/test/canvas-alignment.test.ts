import { expect, test } from "bun:test";
import { calculateNodeAlignment, createNodeAlignmentContext } from "@/lib/canvas/canvas-project-domain";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function card(id: string, x: number, y: number, width = 100): CanvasNodeData {
    return { id, position: { x, y }, width, height: 100, type: CanvasNodeType.Image, title: id };
}

test("对齐在等距候选中遵循文档顺序，包含阈值边界，忽略折叠批次的子节点", () => {
    const nodes = [
        card("moving", 0, 0), card("first", 104, 220), card("second", 96, 200),
        { ...card("hidden", 100, 201), metadata: { batchRootId: "first" } },
    ];
    const context = createNodeAlignmentContext(nodes, [{ id: "moving", x: 0, y: 0 }]);
    expect(calculateNodeAlignment(context, { x: 100, y: 201 }, 4)).toEqual({
        offset: { x: 104, y: 200 }, guides: { vertical: 104, horizontal: 200 },
    });
    expect(calculateNodeAlignment(context, { x: 100, y: 210 }, 3).offset).toEqual({ x: 100, y: 210 });
});

test("密集网格中的多选对齐按整组边界和中心计算", () => {
    const grid = Array.from({ length: 4096 }, (_, i) => card(String(i), (i % 64) * 400, Math.floor(i / 64) * 400, 120));
    const context = createNodeAlignmentContext([card("a", 0, 0), card("b", 100, 0), ...grid],
        [{ id: "a", x: 0, y: 0 }, { id: "b", x: 100, y: 0 }]);
    expect(calculateNodeAlignment(context, { x: 11958, y: 8003 }, 5)).toEqual({
        offset: { x: 11960, y: 8000 }, guides: { vertical: 12060, horizontal: 8000 },
    });
    expect(calculateNodeAlignment(context, { x: 11922, y: 7999 }, 5).guides.vertical).toBe(12120);
});
