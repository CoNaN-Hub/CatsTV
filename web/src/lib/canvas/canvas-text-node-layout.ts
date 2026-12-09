import { CANVAS_TEXT_MIN_HEIGHT, NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { FRAME_PADDING, isCanvasFolderNode } from "@/lib/canvas/canvas-frame";
import { usesCanvasCustomNodeContent } from "@/lib/canvas/canvas-node-content-policy";
import { canvasRichTextHTML } from "@/lib/canvas/canvas-rich-text";
import { canvasNodeBounds } from "@/lib/canvas/canvas-spatial-index";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";

// Standard text shells reserve a one-pixel border on each side in all states.
const SHELL_BORDER = 2;
const heightCache = new WeakMap<CanvasNodeMetadata, { width: number; height: number }>();

export function canFitCanvasTextNode(node: CanvasNodeData) {
    const metadata = node.metadata;
    return node.type === CanvasNodeType.Text
        && !metadata?.freeResize && !metadata?.locked
        && !usesCanvasCustomNodeContent(node);
}

export function canvasTextFontSize(node: CanvasNodeData) {
    const size = node.metadata?.fontSize;
    return typeof size === "number" && Number.isFinite(size) ? Math.min(32, Math.max(10, size)) : 14;
}

/** Measure in world pixels using the same wrapping and typography as the card.
 * A detached batch is mounted once per content change, independent of the camera. */
function measureCanvasTextNodeHeights(nodes: CanvasNodeData[]) {
    const heights = new Map<string, number>();
    const probes: { node: CanvasNodeData; element: HTMLDivElement }[] = [];
    for (const node of nodes) {
        if (!canFitCanvasTextNode(node) || node.metadata?.status === "loading" || node.metadata?.status === "error") continue;
        const metadata = node.metadata;
        if (!metadata?.content && !metadata?.richText) {
            heights.set(node.id, metadata?.manualSize ? node.height : NODE_DEFAULT_SIZE[CanvasNodeType.Text].height);
            continue;
        }
        const cached = heightCache.get(metadata);
        if (cached?.width === node.width) {
            heights.set(node.id, cached.height);
            continue;
        }
        if (typeof document === "undefined" || !document.body || !Number.isFinite(node.width) || node.width <= SHELL_BORDER) continue;
        const element = document.createElement("div");
        element.className = "canvas-text-body";
        element.style.width = `${node.width - SHELL_BORDER}px`;
        element.style.fontSize = `${canvasTextFontSize(node)}px`;
        const richHTML = canvasRichTextHTML(metadata.richText);
        if (richHTML) {
            element.dataset.richText = "";
            element.innerHTML = richHTML;
        } else {
            element.textContent = metadata.content ?? "";
        }
        probes.push({ node, element });
    }
    if (probes.length) {
        const host = document.createElement("div");
        host.className = "canvas-text-measure";
        host.setAttribute("aria-hidden", "true");
        host.append(...probes.map(({ element }) => element));
        document.body.append(host);
        try {
            for (const { node, element } of probes) {
                const height = Math.max(CANVAS_TEXT_MIN_HEIGHT, Math.ceil(element.getBoundingClientRect().height) + SHELL_BORDER);
                heightCache.set(node.metadata!, { width: node.width, height });
                heights.set(node.id, height);
            }
        } finally {
            host.remove();
        }
    }
    return heights;
}

export function fitCanvasTextResizeHeight(node: CanvasNodeData, width: number, height: number) {
    if (!canFitCanvasTextNode(node) || !(node.metadata?.content || node.metadata?.richText)) return height;
    const naturalHeight = measureCanvasTextNodeHeights([{ ...node, width }]).get(node.id);
    return Math.max(height, naturalHeight ?? height);
}

export function fitCanvasTextNodes(nodes: CanvasNodeData[]): CanvasNodeData[] {
    const heights = measureCanvasTextNodeHeights(nodes);
    const fitted = new Map<string, CanvasNodeData>();
    const frameBottoms = new Map<string, number>();
    for (const node of nodes) {
        const naturalHeight = heights.get(node.id);
        if (naturalHeight === undefined) continue;
        const height = node.metadata?.manualSize ? Math.max(node.height, naturalHeight) : naturalHeight;
        if (height === node.height) continue;
        const next = { ...node, height };
        fitted.set(node.id, next);
        if (node.parentId && height > node.height) {
            const bottom = canvasNodeBounds(next).bottom + FRAME_PADDING;
            frameBottoms.set(node.parentId, Math.max(frameBottoms.get(node.parentId) ?? -Infinity, bottom));
        }
    }
    if (!fitted.size) return nodes;
    return nodes.map(node => {
        const bottom = frameBottoms.get(node.id);
        if (bottom === undefined || node.type !== CanvasNodeType.Frame || isCanvasFolderNode(node) || node.metadata?.locked) return fitted.get(node.id) ?? node;
        const frame = node.metadata?.frame;
        const height = bottom - node.position.y;
        if (height <= (frame?.collapsed ? frame.expandedHeight ?? node.height : node.height)) return node;
        return {
            ...node,
            height: frame?.collapsed ? node.height : height,
            metadata: { ...node.metadata, frame: { ...frame, collapsed: Boolean(frame?.collapsed), expandedHeight: height, expandedWidth: frame?.collapsed ? frame.expandedWidth : node.width } },
        };
    });
}
