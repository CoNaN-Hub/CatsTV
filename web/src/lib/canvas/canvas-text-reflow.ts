import { FRAME_PADDING, isCanvasFolderNode, isFrameNode } from "@/lib/canvas/canvas-frame";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const NODE_CLEARANCE = 32;

type Placement = {
    node: CanvasNodeData;
    footprint: number;
    affected: boolean;
    expanding: boolean;
    fixed: boolean;
};

function intersectsAt(item: Placement, y: number, other: Placement, clearance: number) {
    const { node } = item;
    const obstacle = other.node;
    return node.position.x < obstacle.position.x + obstacle.width &&
        obstacle.position.x < node.position.x + node.width &&
        y < obstacle.position.y + other.footprint + clearance &&
        obstacle.position.y < y + item.footprint + clearance;
}

/** Reflow only the columns reached by text growth. Coordinates remain in canvas
 * space, including those of frame children and the endpoints of existing edges. */
export function reflowCanvasTextGrowth(
    nodes: CanvasNodeData[],
    heights: ReadonlyMap<string, number>,
    newFootprints?: ReadonlySet<string>,
): CanvasNodeData[] {
    const changed = new Map<string, CanvasNodeData>();
    const grown = new Set(newFootprints);
    for (const node of nodes) {
        const height = heights.get(node.id);
        if (height === undefined || height === node.height) continue;
        changed.set(node.id, { ...node, height });
        if (height > node.height) grown.add(node.id);
    }
    if (!grown.size) return changed.size ? nodes.map(node => changed.get(node.id) ?? node) : nodes;

    const byId = new Map(nodes.map(node => [node.id, node]));
    const siblings = new Map<string | null, CanvasNodeData[]>();
    for (const node of nodes) {
        const parent = node.parentId ? byId.get(node.parentId) : undefined;
        const parentId = parent?.id !== node.id && isFrameNode(parent) ? parent.id : null;
        const group = siblings.get(parentId);
        if (group) group.push(node);
        else siblings.set(parentId, [node]);
    }
    const read = (node: CanvasNodeData) => changed.get(node.id) ?? node;
    const footprints = new Map<string, number>();
    const locked = new Map<string, boolean>();
    function isFixed(node: CanvasNodeData): boolean {
        const known = locked.get(node.id);
        if (known !== undefined) return known;
        const ownLock = Boolean(node.metadata?.locked);
        locked.set(node.id, ownLock);
        const result = ownLock || Boolean(siblings.get(node.id)?.some(isFixed));
        locked.set(node.id, result);
        return result;
    }

    function translate(node: CanvasNodeData, dy: number) {
        const visit = [node];
        while (visit.length) {
            const item = read(visit.pop()!);
            changed.set(item.id, { ...item, position: { ...item.position, y: item.position.y + dy } });
            visit.push(...(siblings.get(item.id) ?? []));
        }
    }

    function fitFrame(frame: CanvasNodeData, children: CanvasNodeData[]) {
        const state = frame.metadata?.frame;
        const expandedHeight = state?.collapsed ? state.expandedHeight ?? frame.height : frame.height;
        const height = Math.max(expandedHeight, ...children.map(child => {
            const content = read(child);
            return content.position.y + (footprints.get(child.id) ?? content.height) - frame.position.y + FRAME_PADDING;
        }));
        if (height > expandedHeight && !frame.metadata?.locked) {
            changed.set(frame.id, {
                ...frame,
                height: state?.collapsed ? frame.height : height,
                metadata: { ...frame.metadata, frame: {
                    ...state, collapsed: Boolean(state?.collapsed), expandedHeight: height,
                    expandedWidth: state?.collapsed ? state.expandedWidth : frame.width,
                } },
            });
        }
        if (!state?.collapsed) footprints.set(frame.id, height);
    }

    function layout(items: CanvasNodeData[]): boolean {
        const ordered = [...items].sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);
        const placements = ordered.map((original): Placement => {
            let affected = grown.has(original.id);
            let expanding = affected;
            const children = siblings.get(original.id);
            if (children && original.type === CanvasNodeType.Frame && !isCanvasFolderNode(original) && layout(children)) {
                fitFrame(read(original), children);
                affected ||= !original.metadata?.frame?.collapsed;
                expanding ||= (footprints.get(original.id) ?? original.height) > original.height;
            }
            const node = read(original);
            return { node, affected, expanding, fixed: isFixed(original), footprint: footprints.get(node.id) ?? node.height };
        });
        if (!placements.some(item => item.affected)) return false;

        const passed: Placement[] = [];
        const affected: Placement[] = [];
        const fixed = placements.filter(item => item.fixed);
        for (const placement of placements) {
            const item = placement.node;
            const oldY = item.position.y;
            const intersects = (other: Placement) => other.node.id !== item.id &&
                intersectsAt(placement, oldY, other, placement.expanding || other.expanding ? NODE_CLEARANCE : 0);
            if (!placement.fixed && (affected.some(intersects) || (placement.affected && fixed.some(intersects)))) {
                let y = oldY;
                const obstacles = [...passed.filter(entry => !entry.fixed), ...fixed]
                    .sort((a, b) => a.node.position.y - b.node.position.y);
                for (const obstacle of obstacles) {
                    if (obstacle.node.id !== item.id && intersectsAt(placement, y, obstacle, NODE_CLEARANCE)) {
                        y = Math.max(y, obstacle.node.position.y + obstacle.footprint + NODE_CLEARANCE);
                    }
                }
                if (y > oldY) {
                    translate(item, y - oldY);
                    placement.node = read(item);
                    placement.affected = true;
                    placement.expanding = true;
                }
            }
            if (placement.affected) affected.push(placement);
            passed.push(placement);
        }
        return true;
    }

    layout(siblings.get(null) ?? []);
    return changed.size ? nodes.map(read) : nodes;
}
