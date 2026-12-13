import { CanvasNodeType, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";

// Keep a bounded set of document checkpoints. Inline typing coalesces; explicit saves don't.
export function textCheckpoint(node: CanvasNodeData, now: number, typing = false): Pick<CanvasNodeMetadata, "textRevisions"> {
    if (node.type !== CanvasNodeType.Text || (!node.metadata?.content && !node.metadata?.richText)) return {};
    const { content = "", richText, textRevisions = [] } = node.metadata;
    if (typing && textRevisions.length && now - Date.parse(textRevisions[0].savedAt) < 30000) return {};
    const entry = { title: node.title, content, richText, savedAt: new Date(now).toISOString() };
    let size = 0;
    const history = [];
    for (const item of [entry, ...textRevisions.slice(0, 19)]) {
        size += JSON.stringify(item).length;
        if (size > 300000) break;
        history.push(item);
    }
    return history.length ? { textRevisions: history } : {};
}
