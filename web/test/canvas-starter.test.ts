import { describe, expect, test } from "bun:test";

import { resolveCanvasEmptyStateKind } from "../src/lib/canvas/canvas-starter";
import { getCanvasStarterSize } from "../src/constant/canvas";
import { preserveUntouchedStoredNodes } from "../src/lib/canvas/canvas-document-patch";
import { ensureMediaNodeMinimumSize, fitCanvasStarterNodes } from "../src/lib/canvas/canvas-node-size";
import { createCanvasNode } from "../src/lib/canvas/canvas-project-domain";
import { CanvasNodeType } from "../src/types/canvas";

describe("canvas starter", () => {
    test("opens a new canvas in the LibTV-style freeform entry", () => {
        expect(resolveCanvasEmptyStateKind({ nodeCount: 0, shortDramaEnabled: true, isProjectLinked: false })).toBe("freeform");
    });
    test("keeps the guided entry opt-in for explicit short-drama starts", () => {
        expect(resolveCanvasEmptyStateKind({ nodeCount: 0, shortDramaEnabled: true, isProjectLinked: false, starterMode: "guided" })).toBe("guided");
    });

    test("persists the freeform choice while the canvas remains empty", () => {
        expect(resolveCanvasEmptyStateKind({ nodeCount: 0, shortDramaEnabled: true, isProjectLinked: false, starterMode: "freeform" })).toBe("freeform");
    });

    test("keeps linked projects on their project-specific empty state", () => {
        expect(resolveCanvasEmptyStateKind({ nodeCount: 0, shortDramaEnabled: true, isProjectLinked: true, starterMode: "freeform" })).toBe("linked");
    });

    test("hides every starter after the first node is created", () => {
        expect(resolveCanvasEmptyStateKind({ nodeCount: 1, shortDramaEnabled: true, isProjectLinked: false, starterMode: "freeform" })).toBe("none");
    });
});

test("new square and landscape starters keep their editor footprints after reopen", () => {
    const samples = [
        [CanvasNodeType.Text, 270, 270],
        [CanvasNodeType.Image, 270, 270],
        [CanvasNodeType.Video, 480, 270],
        [CanvasNodeType.Audio, 480, 270],
    ] as const;
    for (const [type, width, height] of samples) {
        const node = createCanvasNode(type, { x: 340, y: 260 }, undefined, getCanvasStarterSize(type));
        expect(node).toMatchObject({ width, height, position: { x: 340 - width / 2, y: 260 - height / 2 } });
        expect(ensureMediaNodeMinimumSize(node)).toBe(node);
        if (type === CanvasNodeType.Video || type === CanvasNodeType.Image) {
            const pending = { ...node, metadata: { ...node.metadata, status: "loading" as const, size: "16:9" } };
            expect(ensureMediaNodeMinimumSize(pending)).toBe(pending);
        }
    }
});

test("opening older ordinary starters clears collisions without resizing content or custom cards", () => {
    const text = createCanvasNode(CanvasNodeType.Text, { x: 175, y: 80 });
    const audio = createCanvasNode(CanvasNodeType.Audio, { x: 160, y: 360 }, undefined, { width: 320, height: 320 });
    const image = createCanvasNode(CanvasNodeType.Image, { x: 570, y: 420 });
    const edited = createCanvasNode(CanvasNodeType.Image, { x: 950, y: 20 }, { manualSize: true });
    const result = createCanvasNode(CanvasNodeType.Image, { x: 660, y: 520 }, { content: "result.png", status: "success" });
    const originals = [text, audio, image, edited, result];
    const fitted = fitCanvasStarterNodes(originals);
    expect(fitted[0]).toMatchObject({ width: 270, height: 270, position: text.position });
    expect(fitted[1]).toMatchObject({ width: 480, height: 270 });
    expect(fitted[1]!.position.y).toBeGreaterThanOrEqual(fitted[0]!.position.y + fitted[0]!.height);
    expect(fitted[2]!).toMatchObject({ width: 270, height: 270 });
    expect(fitted[3]).toBe(edited);
    expect(fitted[4]).toBe(result);
    expect(fitCanvasStarterNodes(fitted)).toBe(fitted);
    expect(originals[1]).toMatchObject({ width: 320, height: 320 });
    const renamed = fitted.map(node => node.id === audio.id ? { ...node, title: "新音频标题" } : node);
    const saved = preserveUntouchedStoredNodes(fitted, originals, renamed);
    expect(saved[1]).toMatchObject({ title: "新音频标题", width: audio.width, height: audio.height, position: audio.position });
    expect(fitCanvasStarterNodes(saved)).toEqual(renamed);
    const grouped = fitted.map(node => node.id === audio.id ? { ...node, parentId: "group" } : node);
    expect(preserveUntouchedStoredNodes(fitted, originals, grouped)[1]).toMatchObject({
        parentId: "group", width: 480, height: 270, position: fitted[1]!.position,
    });
    const resized = fitted.map(node => node.id === audio.id ? {
        ...node, width: 500, height: 290, metadata: { ...node.metadata, manualSize: true },
    } : node);
    expect(preserveUntouchedStoredNodes(fitted, originals, resized)[1]).toMatchObject({
        width: 500, height: 290, position: fitted[1]!.position,
    });
    const growth = fitted.map(node => node.id === text.id ? { ...node, height: node.height + 36 } : node);
    expect(preserveUntouchedStoredNodes(fitted, originals, growth)[1]).toBe(audio);
});
