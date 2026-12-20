import { expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "antd";
import { useCanvasUpload } from "../src/pages/canvas/use-canvas-upload";
import * as imageStorage from "../src/services/image-storage";
import * as assetSync from "../src/services/project-asset-sync";
import { createCanvasPageUiStore } from "../src/stores/canvas/use-canvas-page-ui-store";
import { CanvasNodeType, type CanvasNodeData } from "../src/types/canvas";

test("菜单导入文件和网址避开已落盘的图片节点，指定坐标仍然直接放置", async () => {
    const old: CanvasNodeData = {
        id: "old", title: "旧图", type: CanvasNodeType.Image,
        position: { x: 936, y: 1712 }, width: 720, height: 405,
    };
    let nodes = [old];
    const nodesRef = { current: nodes };
    let upload!: ReturnType<typeof useCanvasUpload>;
    function Harness() {
        upload = useCanvasUpload({
            pageUi: createCanvasPageUiStore(), canvasId: "uploads", nodesRef,
            connectionsRef: { current: [] }, selectedNodeIdsRef: { current: new Set() },
            getCanvasCenter: () => ({ x: 1296, y: 1914 }), screenToCanvas: (x, y) => ({ x, y }),
            setNodes: (op) => { nodes = typeof op === "function" ? op(nodes) : op; },
            setConnections: () => {},
        });
        return null;
    }
    renderToStaticMarkup(
        <QueryClientProvider client={new QueryClient()}>
            <App><Harness /></App>
        </QueryClientProvider>,
    );
    const original = globalThis.Image;
    const save = spyOn(imageStorage, "uploadImage").mockResolvedValue({
        url: "https://example.test/car.png", storageKey: "resource:car", width: 1824, height: 1026,
        bytes: 4096, mimeType: "image/png",
    });
    const ensure = spyOn(assetSync, "ensureCanvasNodeAsset").mockResolvedValue({
        assetId: "asset-car", created: true, linkedToProject: false, confirmed: true,
    });
    try {
        globalThis.Image = class {
            naturalWidth = 1824;
            naturalHeight = 1026;
            async decode() {}
        } as unknown as typeof Image;
        const file = new File(["image"], "car.png", { type: "image/png" });
        upload.handleUploadRequest();
        expect(await upload.handleUploadFiles([file])).toBe(true);
        upload.handleUploadRequest();
        expect(await upload.handleImportUrl("https://example.test/car2.png", "image")).toBe(true);
        expect(nodes).toHaveLength(3);
        expect(nodes[0]).toEqual(old);
        for (const [index, n] of nodes.entries()) {
            if (index > 0) expect(n.metadata?.status).toBe("success");
            for (const prev of nodes.slice(0, index)) {
                expect(n.position.x >= prev.position.x + prev.width || prev.position.x >= n.position.x + n.width
                    || n.position.y >= prev.position.y + prev.height || prev.position.y >= n.position.y + n.height).toBe(true);
            }
        }
        const explicit = { x: 1296, y: 1914 };
        upload.handleUploadRequest(undefined, explicit);
        expect(await upload.handleUploadFiles([file])).toBe(true);
        const placed = nodes.at(-1)!;
        expect(placed.position.x + placed.width / 2).toBe(explicit.x);
        expect(placed.position.y + placed.height / 2).toBe(explicit.y);
        expect(nodes.map(n => n.position)).toEqual(nodesRef.current.map(n => n.position));
    } finally {
        globalThis.Image = original;
        save.mockRestore();
        ensure.mockRestore();
    }
});
