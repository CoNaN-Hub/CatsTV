import { describe, expect, test } from "bun:test";
import { reflowCanvasTextGrowth } from "@/lib/canvas/canvas-text-reflow";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function node(id: string, type: CanvasNodeType, x: number, y: number, width: number, height: number,
    options: Partial<CanvasNodeData> = {}): CanvasNodeData {
    return { id, type, title: id, position: { x, y }, width, height, ...options };
}

function reflow(nodes: CanvasNodeData[], id: string, height: number) {
    return new Map(reflowCanvasTextGrowth(nodes, new Map([[id, height]])).map(item => [item.id, item]));
}

describe("reflow around expanded cards", () => {
    test("moves affected siblings, grows the enclosing frame and clears the next row without moving an independent column", () => {
        const frame = node("frame", CanvasNodeType.Frame, 0, 0, 430, 305);
        const text = node("text", CanvasNodeType.Text, 24, 60, 180, 110, { parentId: frame.id });
        const video = node("video", CanvasNodeType.Video, 24, 198, 180, 80, { parentId: frame.id });
        const picture = node("picture", CanvasNodeType.Image, 225, 183, 170, 92, { parentId: frame.id });
        const lower = node("lower", CanvasNodeType.Audio, 32, 332, 180, 80);
        const next = node("next", CanvasNodeType.Image, 32, 440, 180, 80);
        const other = node("other", CanvasNodeType.Image, 510, 332, 170, 90);
        const items = [picture, next, video, lower, other, frame, text];
        const out = reflow(items, text.id, 330);
        const videoBottom = out.get(video.id)!.position.y + video.height;
        const frameBottom = out.get(frame.id)!.height;
        expect(out.get(text.id)?.position).toEqual(text.position);
        expect(out.get(video.id)!.position.y).toBeGreaterThanOrEqual(390 + 24);
        expect(out.get(picture.id)).toBe(picture);
        expect(frameBottom).toBeGreaterThanOrEqual(videoBottom + 24);
        expect(out.get(lower.id)!.position.y).toBeGreaterThanOrEqual(frameBottom + 24);
        expect(out.get(next.id)!.position.y).toBeGreaterThanOrEqual(out.get(lower.id)!.position.y + lower.height + 24);
        expect(out.get(other.id)).toBe(other);
        const settled = items.map(item => out.get(item.id)!);
        expect(reflowCanvasTextGrowth(settled, new Map([[text.id, 330]]))).toBe(settled);
    });

    test("treats a pre-expanded frame with a newly grown child as an obstacle on reload", () => {
        const frame = node("frame", CanvasNodeType.Frame, 0, 0, 430, 500);
        const text = node("text", CanvasNodeType.Text, 24, 60, 180, 110, { parentId: frame.id });
        const below = node("image", CanvasNodeType.Image, 240, 465, 180, 80);
        const out = reflow([below, frame, text], text.id, 350);
        expect(out.get(frame.id)!.height).toBe(500);
        expect(out.get(below.id)!.position.y).toBeGreaterThanOrEqual(524);
    });

    test("keeps locked nodes stationary, repositions the growing card around them and moves a following frame as a unit", () => {
        const text = node("text", CanvasNodeType.Text, 10, 10, 150, 80);
        const locked = node("locked", CanvasNodeType.Image, 15, 130, 160, 100, { metadata: { locked: true } });
        const frame = node("frame", CanvasNodeType.Frame, 0, 320, 210, 220);
        const child = node("child", CanvasNodeType.Video, 24, 390, 160, 100, { parentId: frame.id });
        const out = reflow([frame, child, locked, text], text.id, 270);
        expect(out.get(locked.id)).toBe(locked);
        expect(out.get(text.id)!.position.y).toBeGreaterThanOrEqual(254);
        expect(out.get(frame.id)!.position.y).toBeGreaterThanOrEqual(out.get(text.id)!.position.y + 270 + 24);
        expect(out.get(child.id)!.position.y - out.get(frame.id)!.position.y).toBe(70);
    });

    test("updates the expanded dimensions of a collapsed backboard without pushing visible neighbors", () => {
        const frame = node("frame", CanvasNodeType.Frame, 0, 0, 240, 144,
            { metadata: { frame: { collapsed: true, expandedWidth: 400, expandedHeight: 240 } } });
        const text = node("text", CanvasNodeType.Text, 24, 60, 200, 100, { parentId: frame.id });
        const lower = node("lower", CanvasNodeType.Image, 20, 190, 180, 80);
        const out = reflow([frame, text, lower], text.id, 350);
        expect(out.get(frame.id)?.height).toBe(144);
        expect(out.get(frame.id)?.metadata?.frame?.expandedHeight).toBeGreaterThanOrEqual(434);
        expect(out.get(lower.id)).toBe(lower);
    });

    test("does not push neighbors merely near a pre-expanded backboard when its edge did not change", () => {
        const frame = node("frame", CanvasNodeType.Frame, 0, 0, 430, 500);
        const text = node("text", CanvasNodeType.Text, 24, 60, 180, 110, { parentId: frame.id });
        const below = node("image", CanvasNodeType.Image, 240, 515, 180, 80);
        const out = reflow([below, frame, text], text.id, 350);
        expect(out.get(below.id)).toBe(below);
    });

    test("uses the visible overflow of a locked backboard to clear an outside node", () => {
        const frame = node("frame", CanvasNodeType.Frame, 0, 0, 430, 320, { metadata: { locked: true } });
        const text = node("text", CanvasNodeType.Text, 24, 60, 180, 110, { parentId: frame.id });
        const below = node("image", CanvasNodeType.Image, 24, 380, 180, 80);
        const out = reflow([below, frame, text], text.id, 380);
        expect(out.get(frame.id)).toBe(frame);
        expect(out.get(below.id)!.position.y).toBeGreaterThanOrEqual(440 + 24);
    });

    test("an already measured inserted card or reopened frame can still push overlapping neighbors", () => {
        const below = node("image", CanvasNodeType.Image, 24, 230, 180, 80);
        for (const type of [CanvasNodeType.Text, CanvasNodeType.Frame]) {
            const expanded = node("expanded", type, 0, 20, 430, 310);
            const out = reflowCanvasTextGrowth([below, expanded], new Map(), new Set([expanded.id]));
            expect(out[0].position.y).toBeGreaterThanOrEqual(330 + 24);
            expect(out[1]).toBe(expanded);
        }
    });
});
