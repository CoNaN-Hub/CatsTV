import { ListChecks, Minus, Plus, RotateCcw } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type TouchEvent } from "react";
import { useBlobPreview } from "./layered-tool-common";
import type { RasterLayer } from "./psd-project";
import "./depth-stage.css";

type StageProps = {
    width: number;
    height: number;
    layers: RasterLayer[];
    selected: string[];
    locked: string[];
    onSelect: (id: string, additive: boolean) => void;
    onMove: (id: string, x: number, y: number) => void;
    depth: boolean;
    disabled: boolean;
};

type Point = { x: number; y: number };
const defaults = { yaw: 44, pitch: 17, spacing: 52, zoom: 1, x: 0, y: 0 };
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

type Gesture = Point & {
    pointer: number;
    layer?: RasterLayer;
    view: typeof defaults;
    additive: boolean;
    action: "pan" | "rotate" | "move" | "select";
    dragged: boolean;
};
type Pinch = Point & { distance: number; view: typeof defaults };

function zoomAt(view: typeof defaults, factor: number, anchor: Point = { x: 0, y: 0 }) {
    const zoom = clamp(view.zoom * factor, .25, 8);
    return {
        ...view, zoom,
        x: anchor.x + (view.x - anchor.x) * zoom / view.zoom,
        y: anchor.y + (view.y - anchor.y) * zoom / view.zoom,
    };
}

// Work in document pixels until the projected bounds are known. The eye stays
// outside the entire box even at the steepest rotation and widest spacing.
function project(width: number, height: number, layers: RasterLayer[], depth: boolean,
    view: typeof defaults, size: Point) {
    const left = Math.min(0, ...layers.map(layer => layer.x));
    const top = Math.min(0, ...layers.map(layer => layer.y));
    const right = Math.max(width, ...layers.map(layer => layer.x + layer.width));
    const bottom = Math.max(height, ...layers.map(layer => layer.y + layer.height));
    const span = Math.max(1, right - left, bottom - top);
    const gap = depth ? span * view.spacing / 100 / Math.sqrt(Math.max(1, layers.length - 1)) : 0;
    const extent = Math.max(0, layers.length - 1) * gap;
    const distance = Math.hypot(span, extent) * 3;
    const rotation = new DOMMatrix().rotate(depth ? view.pitch : 0, depth ? view.yaw : 0);
    const cx = (left + right) / 2;
    const cy = (top + bottom) / 2;
    const zAt = (index: number) => index * gap - extent / 2;
    // Cropped foreground sprites need only their own bounds, not a full canvas at every depth.
    const corners = [];
    const planes = [{ x: 0, y: 0, width, height }, ...layers];
    for (const [index, plane] of planes.entries()) {
        const z = zAt(Math.max(0, index - 1));
        for (const x of [plane.x - cx, plane.x + plane.width - cx]) {
            for (const y of [plane.y - cy, plane.y + plane.height - cy]) {
                const point = rotation.transformPoint({ x, y, z });
                const magnification = distance / (distance - point.z);
                corners.push({ x: point.x * magnification, y: point.y * magnification });
            }
        }
    }
    const xs = corners.map(point => point.x);
    const ys = corners.map(point => point.y);
    const padding = Math.min(48, Math.min(size.x, size.y) * .14);
    const scale = view.zoom * Math.min(
        (size.x - padding) / (Math.max(...xs) - Math.min(...xs)),
        (size.y - padding) / (Math.max(...ys) - Math.min(...ys)),
    );
    const originX = size.x / 2 + view.x - scale * (Math.min(...xs) + Math.max(...xs)) / 2;
    const originY = size.y / 2 + view.y - scale * (Math.min(...ys) + Math.max(...ys)) / 2;
    return {
        scale,
        scene: {
            left: originX,
            top: originY,
            transform: depth ? `perspective(${distance * scale}px) ${rotation}` : undefined,
        },
        plane(rect: Point & { width: number; height: number }, index: number) {
            return {
                left: (rect.x - cx) * scale, top: (rect.y - cy) * scale,
                width: rect.width * scale, height: rect.height * scale,
                transform: depth ? `translateZ(${zAt(index) * scale}px)` : undefined,
            };
        },
        // Intersect the pointer ray with each plane in the unrotated stack.
        ray(x: number, y: number) {
            const inverse = rotation.inverse();
            const eye = inverse.transformPoint({ z: distance });
            const screen = inverse.transformPoint({ x: (x - originX) / scale, y: (y - originY) / scale });
            return (index: number) => {
                const t = (zAt(index) - eye.z) / (screen.z - eye.z);
                return { x: cx + eye.x + (screen.x - eye.x) * t, y: cy + eye.y + (screen.y - eye.y) * t };
            };
        },
    };
}

function RasterImage({ layer }: { layer: RasterLayer }) {
    const url = useBlobPreview(layer.image);
    return url ? <img alt={layer.name} src={url} draggable={false} style={{ opacity: layer.opacity }} /> : null;
}

function hitTest(stage: HTMLElement, layers: RasterLayer[], ray: (index: number) => Point) {
    const planes = stage.querySelectorAll("[data-depth-layer]");
    // Read only the pointed pixel. Full-size alpha buffers can exceed the original PSD in memory.
    const sample = document.createElement("canvas");
    sample.width = sample.height = 1;
    const context = sample.getContext("2d", { willReadFrequently: true });
    if (!context) return;
    for (let index = layers.length - 1; index >= 0; index--) {
        const layer = layers[index];
        const point = ray(index);
        const u = (point.x - layer.x) / layer.width;
        const v = (point.y - layer.y) / layer.height;
        if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) continue;
        const image = planes[index]?.querySelector("img");
        if (!image?.naturalWidth || !image.complete) continue;
        const x = Math.floor(u * image.naturalWidth);
        const y = Math.floor(v * image.naturalHeight);
        context.clearRect(0, 0, 1, 1);
        context.drawImage(image, x, y, 1, 1, 0, 0, 1, 1);
        if (context.getImageData(0, 0, 1, 1).data[3]) return layer;
    }
}

export function DepthStage({ width, height, layers, selected, locked, onSelect, onMove, depth, disabled }: StageProps) {
    const viewport = useRef<HTMLDivElement>(null);
    const gesture = useRef<Gesture | undefined>(undefined);
    const pinch = useRef<Pinch | undefined>(undefined);
    const [size, setSize] = useState<Point>();
    const [view, setView] = useState(defaults);
    const [moving, setMoving] = useState<Point & { id: string }>();
    const [multi, setMulti] = useState(false);
    const visible = layers.filter(layer => layer.visible && layer.opacity > 0 && layer.image && layer.width > 0 && layer.height > 0);
    const projection = size && width > 0 && height > 0 ? project(width, height, visible, depth, view, size) : undefined;

    useLayoutEffect(() => {
        const element = viewport.current!;
        const observer = new ResizeObserver(([{ contentRect }]) => {
            if (contentRect.width && contentRect.height) setSize({ x: contentRect.width, y: contentRect.height });
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    function cancel() {
        gesture.current = undefined;
        pinch.current = undefined;
        setMoving(undefined);
    }

    useEffect(() => {
        cancel();
        setView(current => ({ ...current, zoom: 1, x: 0, y: 0 }));
    }, [depth, width, height]);

    useEffect(() => {
        if (disabled) { cancel(); return; }
        const element = viewport.current!;
        function wheel(event: WheelEvent) {
            event.preventDefault();
            if (gesture.current || pinch.current) return;
            const rect = element.getBoundingClientRect();
            const anchor = { x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2 };
            const delta = event.deltaY * (event.deltaMode === 0 ? 1 : 16);
            setView(current => zoomAt(current, Math.exp(-clamp(delta, -150, 150) * .002), anchor));
        }
        element.addEventListener("wheel", wheel, { passive: false });
        return () => element.removeEventListener("wheel", wheel);
    }, [disabled]);

    function begin(event: PointerEvent<HTMLDivElement>) {
        if (disabled || !projection || gesture.current || pinch.current || event.button > 1) return;
        const element = event.currentTarget;
        const bounds = element.getBoundingClientRect();
        const pan = event.button === 1 || event.altKey;
        const layer = pan ? undefined : hitTest(element, visible, projection.ray(event.clientX - bounds.left, event.clientY - bounds.top));
        event.preventDefault();
        element.focus({ preventScroll: true });
        element.setPointerCapture(event.pointerId);
        gesture.current = {
            pointer: event.pointerId, x: event.clientX, y: event.clientY, layer, view, dragged: false,
            additive: multi || event.shiftKey || event.ctrlKey || event.metaKey,
            action: pan ? "pan" : depth ? "rotate" : !layer ? "pan" : locked.includes(layer.id) ? "select" : "move",
        };
    }

    function touch(event: TouchEvent<HTMLDivElement>) {
        if (disabled || event.touches.length !== 2) { pinch.current = undefined; return; }
        const a = event.touches[0];
        const b = event.touches[1];
        const bounds = event.currentTarget.getBoundingClientRect();
        const x = (a.clientX + b.clientX - bounds.width) / 2 - bounds.left;
        const y = (a.clientY + b.clientY - bounds.height) / 2 - bounds.top;
        const distance = Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY));
        const origin = pinch.current;
        if (!origin) {
            // A second finger takes over an uncommitted layer drag.
            cancel();
            pinch.current = { x, y, distance, view };
        } else {
            const next = zoomAt(origin.view, distance / origin.distance, origin);
            setView({ ...next, x: next.x + x - origin.x, y: next.y + y - origin.y });
        }
    }

    function drag(event: PointerEvent<HTMLDivElement>, finish = false) {
        const state = gesture.current;
        if (!state || disabled || !projection || state.pointer !== event.pointerId) return;
        const { layer, action, view: start } = state;
        const dx = event.clientX - state.x;
        const dy = event.clientY - state.y;
        if (Math.hypot(dx, dy) >= 4) state.dragged = true;
        if (!state.dragged) {
            if (finish && layer) onSelect(layer.id, state.additive);
        } else if (action === "move" && layer && !locked.includes(layer.id)) {
            const x = Math.round(layer.x + dx / projection.scale);
            const y = Math.round(layer.y + dy / projection.scale);
            if (finish) {
                if (!selected.includes(layer.id)) onSelect(layer.id, false);
                if (x !== layer.x || y !== layer.y) onMove(layer.id, x, y);
            } else setMoving({ id: layer.id, x, y });
        } else if (action === "rotate") {
            setView({ ...start, yaw: clamp(Math.round(start.yaw + dx * .3), -72, 72), pitch: clamp(Math.round(start.pitch - dy * .3), -50, 50) });
        } else if (action === "pan") {
            setView({ ...start, x: start.x + dx, y: start.y + dy });
        }
        if (finish) cancel();
    }

    return <div className="atelier-depth" data-depth={depth}>
        <div className="atelier-depth-viewport" ref={viewport} tabIndex={disabled ? -1 : 0} role="group"
            aria-label={depth ? "图层空间预览" : "图层平面预览"}
            onPointerDown={begin} onPointerMove={event => drag(event)} onPointerUp={event => drag(event, true)}
            onTouchStart={touch} onTouchMove={touch} onTouchEnd={touch} onTouchCancel={cancel}
            onLostPointerCapture={event => { if (event.pointerId === gesture.current?.pointer) cancel(); }}
            onKeyDown={event => { if (event.key === "Escape") cancel(); }}>
            {projection && <div className="atelier-depth-scene" style={projection.scene}>
                <div className="atelier-depth-board" style={projection.plane({ x: 0, y: 0, width, height }, 0)} />
                {visible.map((layer, index) => <div key={layer.id} data-depth-layer={layer.id}
                    data-selected={moving?.id === layer.id || selected.includes(layer.id)}
                    style={projection.plane(moving?.id === layer.id ? { ...layer, ...moving } : layer, index)}>
                    <RasterImage layer={layer} />
                </div>)}
            </div>}
            {!visible.length && <span className="atelier-depth-empty">没有可见图层</span>}
        </div>
        <fieldset disabled={disabled} className="atelier-depth-controls" aria-label="预览控制">
            <button type="button" aria-label="缩小" title="缩小" disabled={view.zoom <= .25} onClick={() => setView(zoomAt(view, .8))}><Minus /></button>
            <span className="atelier-depth-zoom" title="相对适应窗口的缩放比例">{Math.round(view.zoom * 100)}%</span>
            <button type="button" aria-label="放大" title="放大" disabled={view.zoom >= 8} onClick={() => setView(zoomAt(view, 1.25))}><Plus /></button>
            <button type="button" aria-label="还原视图" title="还原视图" onClick={() => setView(defaults)}><RotateCcw /></button>
            <button type="button" aria-label="多选图层" title="多选图层" aria-pressed={multi} onClick={() => setMulti(!multi)}><ListChecks /></button>
            <span className="atelier-depth-help">{depth ? "拖动旋转" : "拖动图层移动"} · Alt 拖动平移</span>
            {depth && <>
                <span>间距</span>
                <input aria-label="图层间距" type="range" min={0} max={100} value={view.spacing}
                    onChange={event => setView({ ...view, spacing: event.target.valueAsNumber })} />
                <span>视角</span>
                <input aria-label="视角" type="range" min={-72} max={72} value={view.yaw} aria-valuetext={`${view.yaw}°`}
                    onChange={event => setView({ ...view, yaw: event.target.valueAsNumber })} />
            </>}
        </fieldset>
    </div>;
}
