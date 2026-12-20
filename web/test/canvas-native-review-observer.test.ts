import { expect, test } from "bun:test";
import * as native from "@/pages/canvas/assistant-live-native";
import type { CanvasNativeCreationRun } from "@/types/canvas";

test("native receipt wakes only the observing canvas and source turn, once per admitted image", () => {
    const accepted: CanvasNativeCreationRun = {
        id: "one", provider: "pippit", kind: "image", state: "submitting", sourceMedia: "",
        assistantTurnId: "turn", request: { prompt: "一只紫猫" },
    };
    let observations = 0;
    const unsubscribe = native.subscribeNativeImageReceipts("canvas", "turn", () => { observations++; });
    try {
        native.notifyNativeImageReceipt("different-canvas", accepted);
        native.notifyNativeImageReceipt("canvas", { ...accepted, assistantTurnId: "different-turn" });
        native.notifyNativeImageReceipt("canvas", { ...accepted, assistantTurnId: null });
        native.notifyNativeImageReceipt("canvas", { ...accepted, kind: "video" });
        native.notifyNativeImageReceipt("canvas", { ...accepted, request: undefined, state: "running" });
        expect(observations).toBe(0);
        native.notifyNativeImageReceipt("canvas", accepted);
        native.notifyNativeImageReceipt("canvas", accepted);
        expect(observations).toBe(1);
        native.notifyNativeImageReceipt("canvas", { ...accepted, id: "second" });
        expect(observations).toBe(2);
    } finally {
        unsubscribe();
    }
    native.notifyNativeImageReceipt("canvas", { ...accepted, id: "third" });
    expect(observations).toBe(2);
});
