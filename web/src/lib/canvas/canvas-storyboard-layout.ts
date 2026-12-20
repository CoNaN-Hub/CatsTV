import type { CanvasNodeData } from "@/types/canvas";

// One border pixel on each side belongs to the outer canvas node, not the sheet.
export const STORYBOARD_TOOLBAR_HEIGHT = 44;
export const STORYBOARD_LABEL_HEIGHT = 36;
export const STORYBOARD_HEADER_HEIGHT = STORYBOARD_TOOLBAR_HEIGHT + STORYBOARD_LABEL_HEIGHT;
const MIN_ROW_HEIGHT = 55;
const BORDER = 1;

// A five-shot board fits the default box. More shots scroll below the fixed header.
export function storyboardLayout(node: CanvasNodeData) {
    const count = node.metadata?.storyboard?.rows?.length ?? 0;
    const tableHeight = Math.max(MIN_ROW_HEIGHT, node.height - 2 * BORDER - STORYBOARD_HEADER_HEIGHT);
    const visible = Math.max(1, Math.min(count, Math.floor(tableHeight / MIN_ROW_HEIGHT)));
    const rowHeight = Math.floor(tableHeight / visible);
    return { tableHeight, rowHeight };
}
