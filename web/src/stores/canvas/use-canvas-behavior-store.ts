import { create } from "zustand";

import { canvasBehaviorDefaults, normalizeCanvasBehavior, type CanvasBehavior } from "@/lib/canvas/canvas-behavior";
import { parseCanvasWheelBehavior } from "@/lib/canvas/canvas-wheel";
import { onStorageNamespaceChange, scopedLocalStorage } from "@/lib/user-scope";

const STORAGE_KEY = "canvas:behavior";

function readCanvasBehavior() {
    const defaults = {
        ...canvasBehaviorDefaults,
        showConnections: scopedLocalStorage.getItem("canvas:show-connections") !== "0",
        snapToGrid: scopedLocalStorage.getItem("canvas:snap-to-grid") === "1",
        minimapOpen: scopedLocalStorage.getItem("canvas:minimap") === "1",
        wheelBehavior: parseCanvasWheelBehavior(scopedLocalStorage.getItem("canvas:wheel-behavior")),
    };
    try {
        return normalizeCanvasBehavior(JSON.parse(scopedLocalStorage.getItem(STORAGE_KEY) ?? "null"), defaults);
    } catch {
        return defaults;
    }
}

type CanvasBehaviorState = {
    settings: CanvasBehavior;
    update: (changes: Partial<CanvasBehavior>) => void;
};

export const useCanvasBehaviorStore = create<CanvasBehaviorState>((set) => ({
    settings: readCanvasBehavior(),
    update: (changes) => set(({ settings }) => {
        const next = normalizeCanvasBehavior({ ...settings, ...changes });
        scopedLocalStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        return { settings: next };
    }),
}));

onStorageNamespaceChange(() => useCanvasBehaviorStore.setState({ settings: readCanvasBehavior() }));
