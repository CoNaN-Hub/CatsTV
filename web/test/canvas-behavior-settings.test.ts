import { describe, expect, test } from "bun:test";
import { canvasBehaviorDefaults, canvasInteractionProfile, normalizeCanvasBehavior } from "@/lib/canvas/canvas-behavior";
import { resolveCanvasPointerIntent } from "@/lib/canvas/canvas-selection";
import { canvasWheelIntent } from "@/lib/canvas/canvas-wheel";

const pointer = { altKey: false, background: true, boxSelectEnabled: true, button: 0, ctrlKey: false, metaKey: false, pointerType: "mouse", shiftKey: false, spacePressed: false };
const wheel = { ctrlKey: true, metaKey: false, shiftKey: false, deltaMode: 0, deltaX: 0, deltaY: 100 };

describe("workspace canvas preferences", () => {
    test("retains existing local defaults and bounds saved rendering values", () => {
        const defaults = { ...canvasBehaviorDefaults, showConnections: false, snapToGrid: true };
        const state = normalizeCanvasBehavior({ wireWidth: 99, wireOpacity: 0.3, wireColor: "url(invalid)", gridSpacing: 5, wheelBehavior: "broken" }, defaults);
        expect(state).toMatchObject({ showConnections: false, snapToGrid: true, wireWidth: 6, wireOpacity: 0.3, wireColor: null, gridSpacing: 8, wheelBehavior: "auto" });
    });

    test("Atelier supports modifier selection and optional Space panning", () => {
        const profile = canvasInteractionProfile("atelier");
        expect(resolveCanvasPointerIntent({ ...pointer, ...profile })).toBe("pan");
        expect(resolveCanvasPointerIntent({ ...pointer, ...profile, metaKey: true })).toBe("select");
        expect(resolveCanvasPointerIntent({ ...pointer, ...profile, spacePressed: true, blankDrag: "marquee" })).toBe("select");
    });

    test("Jimeng supports right-button pan and modifier zoom", () => {
        const profile = canvasInteractionProfile("jimeng");
        expect(resolveCanvasPointerIntent({ ...pointer, ...profile })).toBe("select");
        expect(resolveCanvasPointerIntent({ ...pointer, ...profile, button: 2 })).toBe("pan");
        expect(canvasWheelIntent(wheel, null, 1, profile.wheelBehavior, profile.modifierWheelZoom, profile.shiftWheelPan)).toBe("zoom");
        expect(canvasWheelIntent(wheel, null, 1, "pan", false, true)).toBe("pan");
    });
});
