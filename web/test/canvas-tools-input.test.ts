import { expect, test } from "bun:test";

import { resolveCanvasToolsInput } from "@/pages/canvas/use-canvas-tools-launch";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const baseNode = { id: "selected", title: "走廊", position: { x: 0, y: 0 }, width: 320, height: 180 };

test("hands off the owned original video even when the node only has a storage key and poster", async () => {
    const node: CanvasNodeData = {
        ...baseNode,
        type: CanvasNodeType.Video,
        metadata: {
            storageKey: "resource:hallway-original",
            previewContent: "/hallway-poster.jpg",
            naturalWidth: 1920,
            naturalHeight: 1080,
            durationMs: 7200,
        },
    };
    expect(await resolveCanvasToolsInput(node)).toEqual({
        url: "/api/resources/hallway-original/file",
        resourceId: "hallway-original",
        kind: "video",
        name: "走廊",
        width: 1920,
        height: 1080,
        durationMs: 7200,
    });
});

test("hands off original external images using media dimensions only when known", async () => {
    const node: CanvasNodeData = {
        ...baseNode,
        type: CanvasNodeType.Image,
        metadata: { content: "https://example.test/original.jpg", previewContent: "/low-res-poster.jpg" },
    };
    expect(await resolveCanvasToolsInput(node)).toEqual({
        url: "https://example.test/original.jpg",
        kind: "image",
        name: "走廊",
    });
});

test("hands off the owned audio and its duration for transcription", async () => {
    expect(await resolveCanvasToolsInput({
        ...baseNode,
        type: CanvasNodeType.Audio,
        metadata: { storageKey: "resource:audio", durationMs: 1200 },
    })).toEqual({
        url: "/api/resources/audio/file",
        resourceId: "audio",
        kind: "audio",
        name: "走廊",
        width: undefined,
        height: undefined,
        durationMs: 1200,
    });
});

test("rejects nonmedia nodes and media nodes with only a preview", async () => {
    expect(await resolveCanvasToolsInput({ ...baseNode, type: CanvasNodeType.Text, metadata: { content: "走廊" } })).toBeNull();
    expect(await resolveCanvasToolsInput({ ...baseNode, type: CanvasNodeType.Image, metadata: { previewContent: "/image-preview.png" } })).toBeNull();
});
