import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CanvasAssetTray } from "@/components/canvas/canvas-asset-tray";
import { getCanvasStarterSize } from "@/constant/canvas";
import { fitImageNodeToDecodedSize, fitNativeMediaPlaceholder } from "@/lib/canvas/canvas-node-size";
import { applyNodeConfigPatch, createCanvasNode } from "@/lib/canvas/canvas-project-domain";
import { resetInterruptedGeneration } from "@/lib/canvas/canvas-project-generation-recovery";
import { useCanvasNodeState } from "@/pages/canvas/use-canvas-document-state";
import { useCanvasNodeOperations } from "@/pages/canvas/use-canvas-node-operations";
import { createCanvasPageUiStore } from "@/stores/canvas/use-canvas-page-ui-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const center = { x: 387, y: 412.5 };
const note: CanvasNodeData = {
    id: "note", title: "创作手记", type: CanvasNodeType.Text, position: { x: 252, y: 277.5 },
    width: 270, height: 418, metadata: { content: "手记" },
};

function expectClear(a: CanvasNodeData, b: CanvasNodeData) {
    expect(Math.max(
        a.position.x - b.position.x - b.width, b.position.x - a.position.x - a.width,
        a.position.y - b.position.y - b.height, b.position.y - a.position.y - a.height,
    )).toBeGreaterThanOrEqual(36);
}

function menu(nodes: CanvasNodeData[]) {
    let ops!: ReturnType<typeof useCanvasNodeOperations>;
    const nodesRef = { current: nodes };
    function Menu() {
        ops = useCanvasNodeOperations({
            projectId: "canvas", pageUi: createCanvasPageUiStore(), nodesRef,
            connectionsRef: { current: [] }, selectedNodeIdsRef: { current: new Set() },
            defaultDrawingEngine: "excalidraw", getCanvasCenter: () => center,
            setNodes: () => {}, setConnections: () => {}, onNodesDeleted: () => {},
        });
        return null;
    }
    renderToStaticMarkup(<Menu />);
    return { ...ops, nodesRef };
}

// Use the document's real array, updater and media-decoding paths without mounting a browser.
function edit(before: CanvasNodeData[], change: (node: CanvasNodeData) => CanvasNodeData,
    mode: "array" | "update" | "decode" = "update") {
    let result!: CanvasNodeData[];
    let step = 0;
    function Canvas() {
        const { nodes, nodesRef, adoptNodes, setNodes, setNodesState } = useCanvasNodeState();
        if (step === 0) adoptNodes(before);
        if (step === 1) {
            if (mode === "array") setNodes(nodes.map(change));
            else if (mode === "decode") setNodesState(current => current.map(change));
            else setNodes(current => current.map(change));
        }
        if (step === 2) {
            result = nodes;
            expect(nodesRef.current).toBe(nodes);
        }
        step++;
        return null;
    }
    renderToStaticMarkup(<Canvas />);
    return result;
}

test("菜单新建只移动新卡片，明确指定的画布落点原样保留", () => {
    const ops = menu([note]);
    const image = ops.createNode(CanvasNodeType.Image)!;
    expectClear(note, image);
    const audio = ops.createNode(CanvasNodeType.Audio)!;
    expectClear(note, audio);
    expectClear(image, audio);
    expect(ops.nodesRef.current[0]).toBe(note);
    expect(ops.createNode(CanvasNodeType.Image, center)!.position).toEqual(note.position);
});

test("折叠分组时忽略隐藏的子节点，但仍避开组本身", () => {
    const frame: CanvasNodeData = {
        ...note, id: "frame", type: CanvasNodeType.Frame, position: { x: 1040, y: 0 },
        metadata: { frame: { collapsed: true, expandedWidth: 600, expandedHeight: 520 } },
    };
    const hidden = { ...note, parentId: frame.id };
    expect(menu([frame, hidden]).createNode(CanvasNodeType.Image)!.position).toEqual(note.position);
    const visible = { ...frame, position: note.position };
    expectClear(visible, menu([visible, hidden]).createNode(CanvasNodeType.Image)!);
});

test("图片改为横屏时避开已排版的手记，空旷处仍以原中心缩放", () => {
    const image = createCanvasNode(CanvasNodeType.Image, { ...center, x: 693 }, {}, getCanvasStarterSize(CanvasNodeType.Image));
    const ratio = (node: CanvasNodeData) => node.id === image.id ? applyNodeConfigPatch(node, { size: "16:9" }) : node;
    const [fixed, expanded] = edit([note, image], ratio);
    expect(fixed.position).toEqual(note.position);
    expect(expanded).toMatchObject({ width: 720, height: 405 });
    expectClear(fixed, expanded);
    expect(edit([image], ratio)[0].position).toEqual(ratio(image).position);
});

test("引用图片生成视频时，提交和恢复放大占位框都避开源图", () => {
    const source = createCanvasNode(CanvasNodeType.Image, center, { content: "source.png" }, { width: 720, height: 405 });
    const video = createCanvasNode(CanvasNodeType.Video, { x: 1083, y: center.y }, {}, getCanvasStarterSize(CanvasNodeType.Video));
    const pending = { ...video, metadata: { nativeCreation: {
        id: "job", provider: "dreamina" as const, kind: "video" as const, ratio: "16:9", state: "submitting" as const,
        sourceMedia: "empty", startedAt: 123,
    } } };
    const submitted = edit([source, video], node => node.id === video.id ? fitNativeMediaPlaceholder(pending) : node, "array");
    const restored = resetInterruptedGeneration([source, pending]);
    for (const [fixed, result] of [submitted, restored]) {
        expect(fixed.position).toEqual(source.position);
        expect(result).toMatchObject({ width: 720, height: 405 });
        expectClear(fixed, result);
    }
});

test("已有宽屏视频解码时保留视频和相邻手记两者的原位置", () => {
    const video = createCanvasNode(CanvasNodeType.Video, center, { content: "result.mp4" }, { width: 360, height: 270 });
    const right = { ...note, position: { x: 603, y: 277.5 } };
    const [decoded, fixed] = edit([video, right],
        node => node.id === video.id ? fitImageNodeToDecodedSize(node, 1920, 1080) : node, "decode");
    expect(fixed.position).toEqual(right.position);
    expect(decoded).toMatchObject({ width: 720, height: 405 });
    expect(decoded.position).toEqual(video.position);
});

test("拖动、手动缩放、组内与批量布局不参与自动避让", () => {
    const image = createCanvasNode(CanvasNodeType.Image, { ...center, x: 693 }, {}, getCanvasStarterSize(CanvasNodeType.Image));
    for (const update of [
        {},
        { width: 720, metadata: { manualPosition: true } },
        { width: 720, metadata: { manualSize: true } },
        { width: 720, metadata: { freeResize: true } },
        { width: 720, parentId: "frame" },
        { width: 720, metadata: { isBatchRoot: true } },
        { width: 720, metadata: { batchRootId: "batch" } },
        { width: 720, metadata: { locked: true } },
    ]) {
        const [, next] = edit([note, image], node => node.id === image.id ? { ...node, position: note.position, ...update } : node);
        expect(next.position).toEqual(note.position);
    }
});

test("画布素材明确展示当前画布图片数量和搜索范围", () => {
    const markup = renderToStaticMarkup(<CanvasAssetTray controlled={{ open: true, onOpenChange: () => {} }}
        showLibrary={false} libraryAssets={[]} canvasImages={[]} onInsertAsset={() => {}} onFocusCanvasImage={() => {}} />);
    expect(markup).toContain("当前画布图片 0");
    expect(markup).toContain('aria-label="搜索当前画布图片"');
});
