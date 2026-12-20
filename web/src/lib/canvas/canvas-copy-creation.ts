import type { CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";

// A local receipt belongs to one canvas. Copies keep existing media and editable
// settings, but must never resume, acknowledge or replay the original request.
export function detachCopiedCreation(meta: CanvasNodeMetadata): CanvasNodeMetadata {
    const run = meta.nativeCreation;
    if (!run) return meta;
    if (run.state === "completed" && !run.request && !run.needsConfirmation && !meta.taskId &&
        (!meta.externalCreation?.runId || meta.externalCreation.runId === run.id)) return meta;
    const copy = { ...meta };
    delete copy.nativeCreation;
    return copy;
}

export function copyCanvasNodes(nodes: CanvasNodeData[]) {
    return nodes.map(node => {
        if (!node.metadata?.nativeCreation) return node;
        return { ...node, metadata: detachCopiedCreation(node.metadata) };
    });
}
