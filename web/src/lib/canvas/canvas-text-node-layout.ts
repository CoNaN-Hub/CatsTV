import { CANVAS_STARTER_SIZE, CANVAS_TEXT_MIN_HEIGHT, NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { isCanvasFolderNode } from "@/lib/canvas/canvas-frame";
import { usesCanvasCustomNodeContent } from "@/lib/canvas/canvas-node-content-policy";
import { canvasRichTextHTML } from "@/lib/canvas/canvas-rich-text";
import { reflowCanvasTextGrowth } from "@/lib/canvas/canvas-text-reflow";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";

// Standard text shells reserve a one-pixel border on each side in all states.
const SHELL_BORDER = 2;
const starterText = CANVAS_STARTER_SIZE[CanvasNodeType.Text];
const heightCache = new WeakMap<CanvasNodeMetadata, { width: number; height: number }>();

export function canFitCanvasTextNode(node: CanvasNodeData) {
    const metadata = node.metadata;
    return node.type === CanvasNodeType.Text
        && !metadata?.freeResize && !metadata?.locked
        && !usesCanvasCustomNodeContent(node);
}

export function canvasTextFontSize(node: CanvasNodeData) {
    const size = node.metadata?.fontSize;
    return typeof size === "number" && Number.isFinite(size) ? Math.min(32, Math.max(10, size)) : 17;
}

function emptyTextHeight(node: CanvasNodeData) {
    return node.width === starterText.width ? starterText.height : NODE_DEFAULT_SIZE[CanvasNodeType.Text].height;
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
            heights.set(node.id, metadata?.manualSize ? node.height : emptyTextHeight(node));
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
                const height = Math.max(node.width === starterText.width && !node.metadata?.manualSize ? starterText.height : CANVAS_TEXT_MIN_HEIGHT, Math.ceil(element.getBoundingClientRect().height) + SHELL_BORDER);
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

export function fitCanvasTextNodes(nodes: CanvasNodeData[], previous?: CanvasNodeData[]): CanvasNodeData[] {
    const heights = measureCanvasTextNodeHeights(nodes);
    const newFootprints = new Set<string>();
    const before = previous?.length ? new Map(previous.map(node => [node.id, node])) : undefined;
    const editingExistingGraph = before && nodes.some(node => before.has(node.id));
    for (const node of nodes) {
        const naturalHeight = heights.get(node.id);
        if (naturalHeight !== undefined && node.metadata?.manualSize) {
            heights.set(node.id, Math.max(node.height, naturalHeight));
        }
        if (!editingExistingGraph) continue;
        const old = before.get(node.id);
        if (!old && naturalHeight !== undefined && naturalHeight > emptyTextHeight(node)) {
            newFootprints.add(node.id);
        }
        if (node.type === CanvasNodeType.Frame && !isCanvasFolderNode(node) &&
            old?.metadata?.frame?.collapsed && !node.metadata?.frame?.collapsed && node.height > old.height) {
            newFootprints.add(node.id);
        }
    }
    return reflowCanvasTextGrowth(nodes, heights, newFootprints);
}
