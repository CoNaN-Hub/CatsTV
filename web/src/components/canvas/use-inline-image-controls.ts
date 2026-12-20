import { useLayoutEffect, useRef } from "react";
import { subscribeCanvasGraphicsViewportPreview } from "@/lib/canvas/canvas-live-viewport";

// Keep the screen-sized toolbars in the actual canvas, even at low zoom
// or when the workspace sidebar and the chat panel take up most of the window.
export function useInlineImageControls() {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const host = ref.current;
        const viewport = host?.closest<HTMLDivElement>("[data-canvas-viewport]");
        if (!host || !viewport) return;
        const controls = [...host.querySelectorAll<HTMLElement>(":scope > [data-canvas-live-scale]")];
        const place = () => {
            const area = viewport.getBoundingClientRect();
            const node = host.getBoundingClientRect();
            if (!node.width || !node.height || !host.offsetHeight || area.width < 32) return;
            const center = node.left + node.width / 2;
            const scale = node.height / host.offsetHeight;
            // offsetTop ignores translations from the previous frame. The
            // upper row scales about its bottom, the lower one about its top.
            const rows = controls.map(bar => {
                const { height, width } = bar.getBoundingClientRect();
                const top = node.top + bar.offsetTop * scale + (bar.offsetTop < 0 ? bar.offsetHeight * scale - height : 0);
                return { bar, height, width: Math.min(width, area.width - 16), top };
            });
            let remaining = rows.reduce((sum, row) => sum + row.height + 8, 0);
            // Leave room for the canvas title and the bottom composer. Keep
            // both rows reachable when only a sliver of the image is visible.
            const spare = Math.max(0, area.height - remaining);
            let minTop = area.top + Math.min(52, spare / 3);
            const bottom = area.bottom - Math.min(104, 2 * spare / 3);
            for (const { bar, height, width, top } of rows) {
                const left = Math.max(area.left + 8 + width / 2, Math.min(center, area.right - 8 - width / 2));
                const y = Math.max(minTop, Math.min(top, bottom - remaining));
                bar.style.maxWidth = (area.width - 16) + "px";
                bar.style.left = ((left - node.left) / node.width * 100) + "%";
                bar.style.translate = y === top ? "" : "0 " + (y - top) / scale + "px";
                minTop = y + height + 8;
                remaining -= height + 8;
            }
        };
        const observer = new ResizeObserver(place);
        for (const element of [host, viewport, ...controls]) observer.observe(element);
        const unsubscribe = subscribeCanvasGraphicsViewportPreview(viewport, place);
        place();
        return () => {
            observer.disconnect();
            unsubscribe();
        };
    }, []);
    return ref;
}
