import { expect, test } from "bun:test";

import { canvasNodeDragEndChrome, canvasNodeInteractionStartChrome, resolvePromptDialogNode } from "@/pages/canvas/canvas-pointer-chrome";
import { canAutoOpenCanvasNodePromptPanel } from "@/lib/canvas/canvas-node-semantics";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function node(id: string, type: CanvasNodeData["type"], metadata: CanvasNodeData["metadata"] = {}): CanvasNodeData {
    return { id, type, title: id, position: { x: 0, y: 0 }, width: 720, height: 405, metadata };
}

test("drag end keeps the prompt panel on a generator and the media toolbar on a result", () => {
    expect(canvasNodeDragEndChrome(undefined)).toEqual({ dialogNodeId: null, toolbarNodeId: undefined });
    expect(canvasNodeDragEndChrome(node("gen", CanvasNodeType.Config))).toEqual({ dialogNodeId: "gen" });
    expect(canvasNodeDragEndChrome(node("result", CanvasNodeType.Image, { content: "resource:1", nodeRole: "result" }))).toEqual({
        dialogNodeId: null,
        toolbarNodeId: "result",
    });
});
test("empty text and media wait for an explicit edit even with a saved draft", () => {
    for (const type of [CanvasNodeType.Text, CanvasNodeType.Image, CanvasNodeType.Video, CanvasNodeType.Audio]) {
        for (const metadata of [{}, { prompt: "草稿", status: "idle" as const }]) {
            const empty = node("empty", type, metadata);
            expect(canvasNodeDragEndChrome(empty).dialogNodeId).toBeNull();
            expect(canAutoOpenCanvasNodePromptPanel(empty)).toBe(false);
            expect(resolvePromptDialogNode(empty, true)).toBeNull();
            expect(resolvePromptDialogNode(empty)).toBe(empty);
        }
    }
    const result = node("generated-video", CanvasNodeType.Video, { content: "resource:1", nodeRole: "result", resultOrigin: "generated", status: "success" });
    expect(canvasNodeDragEndChrome(result)).toEqual({ dialogNodeId: null, toolbarNodeId: result.id });
    expect(canAutoOpenCanvasNodePromptPanel(result)).toBe(false);
    expect(resolvePromptDialogNode(result)).toBe(result);
});

test("selecting delivered text leaves explicit generation input editing available", () => {
    const delivered = node("delivery", CanvasNodeType.Text, { status: "idle", content: "Agent 的正文", prompt: "Agent 的正文" });
    const editedDelivery = { ...delivered, metadata: { ...delivered.metadata, content: "修改过的正文" } };
    expect(canvasNodeDragEndChrome(delivered).dialogNodeId).toBeNull();
    expect(canvasNodeDragEndChrome(editedDelivery).dialogNodeId).toBeNull();
    expect(resolvePromptDialogNode(editedDelivery, true)).toBeNull();
    expect(resolvePromptDialogNode(editedDelivery)).toBe(editedDelivery);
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
