import { normalizeHexColor } from "@/lib/canvas/canvas-appearance";
import { parseCanvasWheelBehavior, type CanvasWheelBehavior } from "@/lib/canvas/canvas-wheel";

export const canvasBehaviorRanges = {
    wireWidth: { min: 0.5, max: 6, step: 0.1 },
    wireOpacity: { min: 0.1, max: 1, step: 0.01 },
    wireHitWidth: { min: 5, max: 32, step: 1 },
    gridSpacing: { min: 8, max: 64, step: 0.1 },
    gridDotSize: { min: 0.25, max: 2, step: 0.05 },
    soundVolume: { min: 0, max: 100, step: 1 },
} as const;

export const canvasSoundPresets = ["crystal", "droplet", "chime", "ding", "custom"] as const;
export type CanvasSoundPreset = typeof canvasSoundPresets[number];
export type CanvasInteractionMode = "native" | "atelier" | "jimeng";

export type CanvasInteraction = {
    blankDrag: "tool" | "pan" | "marquee";
    modifierMarquee: boolean;
    wheelBehavior: CanvasWheelBehavior;
    modifierWheelZoom: boolean;
    shiftWheelPan: boolean;
    rightDragPan: boolean;
    spaceHand: boolean;
};

const nativeInteraction: CanvasInteraction = {
    blankDrag: "tool", modifierMarquee: true, wheelBehavior: "auto",
    modifierWheelZoom: true, shiftWheelPan: true, rightDragPan: false, spaceHand: true,
};

const interactions: Record<CanvasInteractionMode, CanvasInteraction> = {
    native: nativeInteraction,
    atelier: { blankDrag: "pan", modifierMarquee: true, wheelBehavior: "zoom", modifierWheelZoom: false, shiftWheelPan: false, rightDragPan: false, spaceHand: false },
    jimeng: { blankDrag: "marquee", modifierMarquee: false, wheelBehavior: "pan", modifierWheelZoom: true, shiftWheelPan: true, rightDragPan: true, spaceHand: true },
};

export function canvasInteractionProfile(mode: CanvasInteractionMode) {
    return interactions[mode];
}

export function currentCanvasInteractionProfile(current: CanvasInteraction): CanvasInteractionMode | "custom" {
    return (Object.keys(interactions) as CanvasInteractionMode[]).find((name) =>
        (Object.keys(nativeInteraction) as (keyof CanvasInteraction)[]).every((key) => interactions[name][key] === current[key]),
    ) ?? "custom";
}

export type CanvasBehavior = CanvasInteraction & {
    showConnections: boolean;
    wireTilt: boolean;
    wireMarquee: boolean;
    wireFlow: boolean;
    wireWidth: number;
    wireOpacity: number;
    wireHitWidth: number;
    wireColor: string | null;
    followNewNodes: boolean;
    gridVisible: boolean;
    snapToGrid: boolean;
    minimapOpen: boolean;
    gridSpacing: number;
    gridDotSize: number;
    alignmentGuides: boolean;
    locateAnimation: boolean;
    backgroundGlow: boolean;
    backgroundColor: string | null;
    compactPromptParams: boolean;
    gridMode: "project" | "dots" | "lines";
    doubleClickCreate: boolean;
    showNodeDelete: boolean;
    nodeTimer: boolean;
    dragLift: boolean;
    nodeAnimation: boolean;
    hideInputPreviews: boolean;
    nodeTitles: boolean;
    nodeStarter: boolean;
    nodeHoverTools: boolean;
    nodeConnectHandles: boolean;
    soundEnabled: boolean;
    soundPreset: CanvasSoundPreset;
    soundVolume: number;
    soundFailure: boolean;
    soundOnlyInBackground: boolean;
    soundCustomName: string;
};

export const canvasBehaviorDefaults: CanvasBehavior = {
    ...nativeInteraction,
    showConnections: true, wireTilt: true, wireMarquee: false, wireFlow: true,
    wireWidth: 1.5, wireOpacity: 0.62, wireHitWidth: 16, wireColor: null,
    followNewNodes: false, gridVisible: true, snapToGrid: false, minimapOpen: false,
    gridSpacing: 21.2, gridDotSize: 0.8, alignmentGuides: true, locateAnimation: true,
    backgroundGlow: false, backgroundColor: null, compactPromptParams: false, gridMode: "project", doubleClickCreate: true,
    showNodeDelete: true, nodeTimer: true, dragLift: false, nodeAnimation: true, hideInputPreviews: false,
    nodeTitles: true, nodeStarter: true, nodeHoverTools: true, nodeConnectHandles: true,
    soundEnabled: false, soundPreset: "crystal", soundVolume: 60, soundFailure: false, soundOnlyInBackground: false, soundCustomName: "",
};

export function normalizeCanvasBehavior(value: unknown, defaults = canvasBehaviorDefaults): CanvasBehavior {
    const saved = value && typeof value === "object" ? value as Partial<CanvasBehavior> : {};
    const result = { ...defaults };
    const booleanKeys = (Object.keys(defaults) as (keyof CanvasBehavior)[]).filter(
        (key): key is keyof { [Key in keyof CanvasBehavior as CanvasBehavior[Key] extends boolean ? Key : never]: boolean } => typeof defaults[key] === "boolean",
    );
    for (const key of booleanKeys) {
        if (typeof saved[key] === "boolean") result[key] = saved[key];
    }
    for (const key of Object.keys(canvasBehaviorRanges) as (keyof typeof canvasBehaviorRanges)[]) {
        const setting = saved[key];
        const { min, max } = canvasBehaviorRanges[key];
        if (typeof setting === "number" && Number.isFinite(setting)) result[key] = Math.max(min, Math.min(max, setting));
    }
    if (saved.blankDrag === "tool" || saved.blankDrag === "pan" || saved.blankDrag === "marquee") result.blankDrag = saved.blankDrag;
    if (saved.gridMode === "project" || saved.gridMode === "dots" || saved.gridMode === "lines") result.gridMode = saved.gridMode;
    if (typeof saved.wheelBehavior === "string") result.wheelBehavior = parseCanvasWheelBehavior(saved.wheelBehavior);
    if (typeof saved.wireColor === "string") result.wireColor = normalizeHexColor(saved.wireColor);
    if (saved.wireColor === null) result.wireColor = null;
    if (typeof saved.backgroundColor === "string") result.backgroundColor = normalizeHexColor(saved.backgroundColor);
    if (saved.backgroundColor === null) result.backgroundColor = null;
    if (typeof saved.soundCustomName === "string") result.soundCustomName = saved.soundCustomName.slice(0, 120);
    if (saved.soundPreset && canvasSoundPresets.includes(saved.soundPreset)) result.soundPreset = saved.soundPreset;
    if (result.soundPreset === "custom" && !result.soundCustomName) result.soundPreset = defaults.soundPreset;
    return result;
}
