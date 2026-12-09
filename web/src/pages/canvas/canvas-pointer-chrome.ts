import { canAutoOpenCanvasNodePromptPanel, canOpenCanvasNodePromptPanel, canShowCanvasMediaStarter, isCanvasMediaResultNode } from "@/lib/canvas/canvas-node-semantics";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

export type CanvasNodeDragEndChrome = {
    dialogNodeId: string | null;
    toolbarNodeId?: string;
};

export function canvasNodeDragEndChrome(node: CanvasNodeData | undefined): CanvasNodeDragEndChrome {
    if (!node || isCanvasMediaResultNode(node) || canShowCanvasMediaStarter(node) || !canAutoOpenCanvasNodePromptPanel(node)) {
        return {
            dialogNodeId: null,
            toolbarNodeId: node && isCanvasMediaResultNode(node) ? node.id : undefined,
        };
    }
    // A drag selects a new node even though it is not a click. Keep the
    // generation editor bound to the node most recently moved.
    return { dialogNodeId: node.id };
}

export function canvasNodeInteractionStartChrome(input: { segmentRunningAudio: boolean; selectionModifier: boolean }) {
    if (input.segmentRunningAudio) return { ignore: true as const, closeToolbar: false, closeDialog: false };
    return { ignore: false as const, closeToolbar: true, closeDialog: input.selectionModifier };
}

export function resolvePromptDialogNode(candidate: CanvasNodeData | null | undefined, autoOpened = false): CanvasNodeData | null {
    if (!candidate) return null;
    if (autoOpened && candidate.type === CanvasNodeType.Text && !canAutoOpenCanvasNodePromptPanel(candidate)) return null;
    return canOpenCanvasNodePromptPanel(candidate) ? candidate : null;
}

export function isCanvasPointerMoving(isNodeDragging: boolean, dragPreview: { nodeIds: ReadonlySet<string> } | null | undefined): boolean {
    return isNodeDragging || Boolean(dragPreview?.nodeIds.size);
}

export function shouldMountCanvasPromptPanel(nodeId: string, isNodeMoving: boolean, pickTargetId: string | null): boolean {
    // Keep the pick session alive while its prompt panel is hidden during a drag.
    return !isNodeMoving || nodeId === pickTargetId;
}
