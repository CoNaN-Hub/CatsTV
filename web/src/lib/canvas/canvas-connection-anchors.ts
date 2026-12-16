import { batchReferenceHandleY } from "@/lib/canvas/canvas-batch-table";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

export function connectionInputHandle(node: CanvasNodeData) {
    return node.type === CanvasNodeType.Script ? "storyboard:context" : undefined;
}

// 吸附、拖拽预览和最终连线共用同一位置。历史分镜 row: 只记录绑定，不参与定位。
export function connectionHandleY(node: CanvasNodeData, handleId?: string) {
    return batchReferenceHandleY(node, handleId) ?? node.position.y + node.height / 2;
}
