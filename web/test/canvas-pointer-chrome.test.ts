import { expect, test } from "bun:test";

import { canvasNodeDragEndChrome, canvasNodeInteractionStartChrome, resolvePromptDialogNode } from "@/pages/canvas/canvas-pointer-chrome";
import { createCanvasPageUiStore } from "@/stores/canvas/use-canvas-page-ui-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function node(id: string, type: CanvasNodeData["type"], metadata: CanvasNodeData["metadata"] = {}): CanvasNodeData {
    return { id, type, title: id, position: { x: 0, y: 0 }, width: 720, height: 405, metadata };
}

test("drag end keeps the prompt panel on a generator and the media toolbar on a result", () => {
    expect(canvasNodeDragEndChrome(undefined)).toEqual({ dialogNodeId: null, toolbarNodeId: undefined });
    expect(canvasNodeDragEndChrome(node("gen", CanvasNodeType.Image, { prompt: "海面" }))).toEqual({ dialogNodeId: "gen" });
    expect(canvasNodeDragEndChrome(node("result", CanvasNodeType.Image, { content: "resource:1", nodeRole: "result" }))).toEqual({
        dialogNodeId: null,
        toolbarNodeId: "result",
    });
});

test("empty media waits for an explicit editing action and generated media uses the result toolbar", () => {
    const empty = node("new-image", CanvasNodeType.Image);
    const result = node("generated-video", CanvasNodeType.Video, { content: "resource:1", nodeRole: "result", resultOrigin: "generated", status: "success" });
    expect(canvasNodeDragEndChrome(empty).dialogNodeId).toBeNull();
    expect(canvasNodeDragEndChrome(result)).toEqual({ dialogNodeId: null, toolbarNodeId: result.id });
});

test("selecting delivered text does not open a prompt, while an empty text generator still does", () => {
    const delivered = node("delivery", CanvasNodeType.Text, { status: "idle", content: "Agent 的正文", prompt: "Agent 的正文" });
    const editedDelivery = { ...delivered, metadata: { ...delivered.metadata, content: "修改过的正文" } };
    expect(canvasNodeDragEndChrome(delivered).dialogNodeId).toBeNull();
    expect(canvasNodeDragEndChrome(editedDelivery).dialogNodeId).toBeNull();
    expect(canvasNodeDragEndChrome(node("empty", CanvasNodeType.Text)).dialogNodeId).toBe("empty");
});

test("audio extraction does not close toolbar chrome", () => {
    expect(canvasNodeInteractionStartChrome({ segmentRunningAudio: true, selectionModifier: true })).toEqual({
        ignore: true,
        closeToolbar: false,
        closeDialog: false,
    });
    expect(canvasNodeInteractionStartChrome({ segmentRunningAudio: false, selectionModifier: true })).toEqual({
        ignore: false,
        closeToolbar: true,
        closeDialog: true,
    });
});

test("incoming text replaces an auto-opened prompt while an explicit open stays available", () => {
    const ui = createCanvasPageUiStore();
    const empty = node("delivery", CanvasNodeType.Text);
    const delivered = { ...empty, metadata: { status: "idle" as const, content: "外部交付" } };
    const resolve = (candidate: CanvasNodeData) => resolvePromptDialogNode(candidate, ui.getState().dialogAutoOpened);

    ui.getState().setDialogNodeId(canvasNodeDragEndChrome(empty).dialogNodeId, "automatic");
    expect(resolve(empty)).toBe(empty);
    expect(resolve(delivered)).toBeNull();

    // The right-click command explicitly opens the same node, even while an
    // older automatic opening is still the selection's recorded panel.
    ui.getState().setDialogNodeId(delivered.id);
    expect(resolve(delivered)).toBe(delivered);
});
