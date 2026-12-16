import type { CanvasConnection, CanvasNodeData, StoryboardRow } from "@/types/canvas";

export function isSharedVideoOutput(connection: CanvasConnection, scriptId: string) {
    return connection.fromNodeId === scriptId && connection.relation === "storyboard-output"
        && !connection.storyboardRowId && !connection.fromHandleId;
}

// A combined clip owns its prompt, duration and media. The common edge keeps
// that ownership intact even if the sheet is later edited down to one row.
export function sharedStoryboardVideoIds(script: CanvasNodeData, connections: CanvasConnection[], nodes: CanvasNodeData[], rows: StoryboardRow[] = []) {
    const shared = new Set(connections.filter((edge) => isSharedVideoOutput(edge, script.id)).map((edge) => edge.toNodeId));
    for (const node of nodes) {
        if ((node.metadata?.storyboardRowIds?.length || 0) > 1) shared.add(node.id);
    }
    for (const group of [script.metadata?.storyboard?.rows || [], rows]) {
        const seen = new Set<string>();
        for (const { videoNodeId } of group) {
            if (!videoNodeId) continue;
            if (seen.has(videoNodeId)) shared.add(videoNodeId);
            seen.add(videoNodeId);
        }
    }
    return shared;
}

// Keep sheet order. Each unbound shot still needs its own output.
export function uniqueStoryboardVideoRows(rows: StoryboardRow[]) {
    const seen = new Set<string>();
    return rows.filter(({ videoNodeId }) => {
        if (!videoNodeId) return true;
        if (seen.has(videoNodeId)) return false;
        seen.add(videoNodeId);
        return true;
    });
}
