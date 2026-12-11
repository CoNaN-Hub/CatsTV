import type { CanvasSpatialBounds } from "@/lib/canvas/canvas-spatial-index";

export function findCanvasMarqueeConnection(container: HTMLElement | null, bounds: CanvasSpatialBounds) {
    const paths = container?.querySelectorAll<SVGPathElement>("path[data-connection-id]");
    if (!paths) return null;
    for (const path of paths) {
        const id = path.dataset.connectionId;
        const box = path.getBBox();
        if (!id || box.x > bounds.right || box.x + box.width < bounds.left || box.y > bounds.bottom || box.y + box.height < bounds.top) continue;
        const length = path.getTotalLength();
        const step = Math.max(0.5, Math.min(8, (bounds.right - bounds.left) / 2, (bounds.bottom - bounds.top) / 2));
        const segments = Math.max(1, Math.min(1024, Math.ceil(length / step)));
        for (let index = 0; index <= segments; index++) {
            const point = path.getPointAtLength(length * index / segments);
            if (point.x >= bounds.left && point.x <= bounds.right && point.y >= bounds.top && point.y <= bounds.bottom) return id;
        }
    }
    return null;
}
