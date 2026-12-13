import { canvasBehaviorDefaults } from "@/lib/canvas/canvas-behavior";
import { subscribeDevicePixelRatio } from "@/lib/canvas/canvas-image-preview-blob";
import { hasCanvasKeyboardHost } from "@/lib/canvas/canvas-keyboard-scope";
import { useShallow } from "zustand/react/shallow";
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { DEFAULT_CANVAS_BACKGROUND_MODE, resolveCanvasAppearance, resolveCanvasGridColor, type CanvasAppearance } from "@/lib/canvas/canvas-appearance";
import { resolveCanvasPointerIntent } from "@/lib/canvas/canvas-selection";
import type { CanvasBackgroundMode, CanvasColorTheme } from "@/lib/canvas-theme";
import { applyCanvasLiveViewport, subscribeCanvasGraphicsViewportPreview, subscribeCanvasViewportPreview } from "@/lib/canvas/canvas-live-viewport";
import { useCanvasBehaviorStore } from "@/stores/canvas/use-canvas-behavior-store";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import type { ViewportTransform } from "@/types/canvas";
import { viewportAtPointScale, type CanvasViewportPoint } from "@/lib/canvas/canvas-viewport";
import { canvasWheelIntent, type CanvasWheelBehavior } from "@/lib/canvas/canvas-wheel";

type InfiniteCanvasProps = {
    interactive?: boolean;
    containerRef: React.RefObject<HTMLDivElement | null>;
    viewport: ViewportTransform;
    appearance?: CanvasAppearance;
    backgroundMode?: CanvasBackgroundMode;
    wheelBehavior?: CanvasWheelBehavior;
    onViewportChange: (viewport: ViewportTransform) => void;
    onViewportPreviewChange?: (viewport: ViewportTransform) => void;
    onCanvasMouseDown?: (event: React.PointerEvent<HTMLDivElement>) => void;
    boxSelectEnabled?: boolean;
    onCanvasDoubleClick?: (event: React.MouseEvent<HTMLDivElement>) => void;
    onCanvasDeselect?: () => void;
    onContextMenu?: (event: React.MouseEvent) => void;
    onDrop?: (event: React.DragEvent<HTMLDivElement>) => void;
    onFileDragEnter?: (event: React.DragEvent<HTMLDivElement>) => void;
    onFileDragLeave?: (event: React.DragEvent<HTMLDivElement>) => void;
    onFileDragOver?: (event: React.DragEvent<HTMLDivElement>) => void;
    children: React.ReactNode;
    graphicsLayer?: React.ReactNode;
    lodDomHidden?: boolean;
};

const CANVAS_WHEEL_IGNORE_SELECTOR = "[data-canvas-no-zoom],[data-canvas-wheel-scroll],[data-canvas-keyboard-scope],input,textarea,select,[contenteditable]:not([contenteditable='false']),.ant-modal,.ant-popover,.ant-dropdown,.ant-select-dropdown,.ant-picker-dropdown";
const CANVAS_POINTER_IGNORE_SELECTOR = "[data-canvas-no-zoom],[data-connection-create-menu],.ant-modal,.ant-popover,.ant-dropdown,.ant-select-dropdown,.ant-picker-dropdown";
const WHEEL_ZOOM_DELTA = 72;
const TRACKPAD_PINCH_ZOOM_DELTA = 24;


type ZoomAnchor = { viewport: ViewportTransform; point: CanvasViewportPoint };
type PinchState = ZoomAnchor & {
    pointerIds: [number, number];
    distance: number;
};
type TrackpadGestureEvent = MouseEvent & { scale: number };

export function InfiniteCanvas({ interactive = true, containerRef, viewport, appearance, backgroundMode = DEFAULT_CANVAS_BACKGROUND_MODE, wheelBehavior = "auto", onViewportChange, onViewportPreviewChange, onCanvasMouseDown, boxSelectEnabled = false, onCanvasDoubleClick, onCanvasDeselect, onContextMenu, onDrop, onFileDragEnter, onFileDragLeave, onFileDragOver, graphicsLayer, lodDomHidden = false, children }: InfiniteCanvasProps) {
    const colorTheme = useActiveTheme();
    const behavior = useCanvasBehaviorStore(useShallow(({ settings }) => ({
        blankDrag: settings.blankDrag, modifierMarquee: settings.modifierMarquee, rightDragPan: settings.rightDragPan, spaceHand: settings.spaceHand,
        modifierWheelZoom: settings.modifierWheelZoom, shiftWheelPan: settings.shiftWheelPan, doubleClickCreate: settings.doubleClickCreate,
        gridVisible: settings.gridVisible, gridMode: settings.gridMode, gridSpacing: settings.gridSpacing, gridDotSize: settings.gridDotSize,
        backgroundGlow: settings.backgroundGlow, backgroundColor: settings.backgroundColor,
    })));
    const gridMode = !behavior.gridVisible ? "blank" : behavior.gridMode === "project" ? backgroundMode : behavior.gridMode;
    const blankDragSelects = behavior.blankDrag === "marquee" || (behavior.blankDrag === "tool" && boxSelectEnabled);
    const rightPannedRef = useRef(false);
    const resolvedAppearance = resolveCanvasAppearance(appearance, colorTheme);
    const panState = useRef({
        isPanning: false,
        pointerId: -1,
        startX: 0,
        startY: 0,
        initialX: 0,
        initialY: 0,
        hasMoved: false,
    });
    const viewportRef = useRef(viewport);
    const scaleRef = useRef(viewport.k);
    const gridRef = useRef<HTMLDivElement>(null);
    const frameRef = useRef<number | null>(null);
    const nextViewportRef = useRef<ViewportTransform | null>(null);
    const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const lastPreviewNotifyRef = useRef(0);
    const interactingRef = useRef(false);
    const touchPointsRef = useRef(new Map<number, CanvasViewportPoint>());
    const pinchStateRef = useRef<PinchState | null>(null);
    const trackpadPinchRef = useRef<ZoomAnchor | null>(null);
    const spacePressedRef = useRef(false);
    const wheelGestureRef = useRef<{ intent: "pan" | "zoom"; at: number; modifiers: number } | null>(null);
    const [isSpacePressed, setIsSpacePressed] = useState(false);
    const [isPanning, setIsPanning] = useState(false);

    useLayoutEffect(() => {
        if (interactive) return;
        const container = containerRef.current;
        for (const id of [panState.current.pointerId, ...touchPointsRef.current.keys()]) {
            if (container?.hasPointerCapture(id)) container.releasePointerCapture(id);
        }
        panState.current.isPanning = false;
        pinchStateRef.current = null;
        trackpadPinchRef.current = null;
        touchPointsRef.current.clear();
        interactingRef.current = false;
        if (frameRef.current) cancelAnimationFrame(frameRef.current);
        if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
        frameRef.current = null;
        syncTimerRef.current = null;
        nextViewportRef.current = null;
        delete container?.dataset.canvasViewportInteracting;
        delete container?.dataset.canvasViewportZooming;
        setIsPanning(false);
        setIsSpacePressed(false);
    }, [interactive, containerRef]);

    useLayoutEffect(() => {
        if (!interactingRef.current) {
            viewportRef.current = viewport;
            scaleRef.current = viewport.k;
        }
        // React 更新内层倍率后，同帧重新计算外层补偿，避免旧倍率重复缩放。
        applyCanvasLiveViewport(containerRef.current, viewportRef.current, !interactingRef.current);
    }, [containerRef, viewport]);

    useLayoutEffect(() => {
        const container = containerRef.current;
        const grid = gridRef.current;
        if (!container || !grid || gridMode !== "dots") return;
        let previousScale = NaN;
        let dpr = window.devicePixelRatio || 1;
        const updateGrid = ({ x, y, k }: ViewportTransform) => {
            const spacing = Math.max(8.32, behavior.gridSpacing * k);
            // Center the repeat on the world origin. Wrap the offset to keep
            // background positions small even on a deeply panned canvas.
            const originOffset = spacing / 2;
            grid.style.setProperty("--canvas-grid-position", `${x % spacing - originOffset}px ${y % spacing - originOffset}px`);
            if (k === previousScale) return;
            previousScale = k;
            const normal = dotGridEase(k, 0.3, 0.85);
            const close = dotGridEase(k, 0.85, 1.55);
            grid.style.setProperty("--canvas-grid-spacing", `${spacing}px`);
            // At a pixel corner the nearest samples are √½ device pixels away.
            // Keep the gradient visible there and fade smaller user-selected dots.
            const density = Math.min(dpr, 2);
            const minRadius = 0.77 / density;
            const size = canvasBehaviorDefaults.gridDotSize;
            const radius = (minRadius + (size - minRadius) * (0.8 * normal + 0.2 * close)) * behavior.gridDotSize / size;
            const opacity = 0.34 * density * (1 - normal) + 0.71 * normal + 0.08 * close;
            grid.style.setProperty("--canvas-dot-radius", `${Math.max(minRadius, radius).toFixed(3)}px`);
            grid.style.setProperty("--canvas-dot-opacity", String(opacity * Math.min(1, radius / minRadius)));
        };
        updateGrid(viewportRef.current);
        const unsubscribeViewport = subscribeCanvasGraphicsViewportPreview(container, updateGrid);
        const unsubscribeDpr = subscribeDevicePixelRatio(next => {
            if (next === dpr) return;
            dpr = next;
            previousScale = NaN;
            updateGrid(viewportRef.current);
        });
        return () => { unsubscribeViewport(); unsubscribeDpr(); };
    }, [behavior.gridDotSize, behavior.gridSpacing, gridMode, containerRef]);

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;
        return subscribeCanvasViewportPreview(container, (next) => {
            viewportRef.current = next;
            scaleRef.current = next.k;
        });
    }, [containerRef]);

    useEffect(
        () => () => {
            if (frameRef.current) cancelAnimationFrame(frameRef.current);
            if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
            delete containerRef.current?.dataset.canvasViewportInteracting;
            delete containerRef.current?.dataset.canvasViewportZooming;
        },
        [containerRef],
    );

    const flushViewportPreview = useCallback((now: number, forceNotify = false) => {
        if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
        const pending = nextViewportRef.current;
        nextViewportRef.current = null;
        if (!pending) return;
        const notify = forceNotify || now - lastPreviewNotifyRef.current >= 32;
        // Paint the latest camera once, then refresh culling. High-frequency
        // pointer input must not schedule page work before its frame is drawn.
        applyCanvasLiveViewport(containerRef.current, pending, notify);
        onViewportPreviewChange?.(pending);
        if (notify) lastPreviewNotifyRef.current = now;
    }, [containerRef, onViewportPreviewChange]);

    const syncViewport = useCallback(() => {
        flushViewportPreview(performance.now(), true);
        if (interactive) onViewportChange(viewportRef.current);
    }, [flushViewportPreview, interactive, onViewportChange]);

    const cancelIdleCommit = useCallback(() => {
        if (syncTimerRef.current !== null) clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
    }, []);

    const finishViewportInteraction = useCallback(() => {
        cancelIdleCommit();
        interactingRef.current = false;
        delete containerRef.current?.dataset.canvasViewportInteracting;
        delete containerRef.current?.dataset.canvasViewportZooming;
        syncViewport();
    }, [cancelIdleCommit, containerRef, syncViewport]);

    const scheduleViewportChange = useCallback(
        (next: ViewportTransform, commitAfterIdle = false) => {
            const scaleChanged = Math.abs(next.k - scaleRef.current) > 1e-6;
            viewportRef.current = next;
            scaleRef.current = next.k;
            interactingRef.current = true;
            const container = containerRef.current;
            if (container && container.dataset.canvasViewportInteracting !== "true") container.dataset.canvasViewportInteracting = "true";
            if (container && scaleChanged && container.dataset.canvasViewportZooming !== "true") container.dataset.canvasViewportZooming = "true";
            nextViewportRef.current = next;
            if (frameRef.current === null) frameRef.current = requestAnimationFrame(flushViewportPreview);
            if (!commitAfterIdle) return;
            if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
            const finishIdleGesture = () => {
                if (frameRef.current !== null) {
                    syncTimerRef.current = setTimeout(finishIdleGesture, 64);
                    return;
                }
                finishViewportInteraction();
            };
            syncTimerRef.current = setTimeout(finishIdleGesture, 120);
        },
        [containerRef, finishViewportInteraction, flushViewportPreview],
    );

    useEffect(() => {
        if (!interactive || !behavior.spaceHand) {
            spacePressedRef.current = false;
            setIsSpacePressed(false);
            return;
        }
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.code !== "Space" || hasCanvasKeyboardHost()) return;
            if (event.target instanceof Element && event.target.closest("input,textarea,select,button,[contenteditable='true']")) return;
            event.preventDefault();
            spacePressedRef.current = true;
            setIsSpacePressed(true);
        };

        const handleKeyUp = (event: KeyboardEvent) => {
            if (event.code !== "Space") return;
            spacePressedRef.current = false;
            setIsSpacePressed(false);
        };

        const handleBlur = () => {
            spacePressedRef.current = false;
            setIsSpacePressed(false);
        };

        window.addEventListener("keydown", handleKeyDown);
        window.addEventListener("keyup", handleKeyUp);
        window.addEventListener("blur", handleBlur);
        return () => {
            window.removeEventListener("keydown", handleKeyDown);
            window.removeEventListener("keyup", handleKeyUp);
            window.removeEventListener("blur", handleBlur);
        };
    }, [interactive, behavior.spaceHand]);

    const handleWheel = useCallback(
        (event: WheelEvent) => {
            const target = event.target instanceof Element ? event.target : null;
            const deltaMode = event.deltaMode;
            const deltaX = wheelDeltaToPixels(event.deltaX, deltaMode);
            const deltaY = wheelDeltaToPixels(event.deltaY, deltaMode);
            const absX = Math.abs(deltaX);
            const absY = Math.abs(deltaY);
            const modifierZoom = event.ctrlKey || event.metaKey;
            if (target?.closest(CANVAS_WHEEL_IGNORE_SELECTOR)) {
                // Controls keep vertical scrolling. Suppress browser zoom and
                // history navigation when the event is over a canvas control.
                if (modifierZoom || event.shiftKey || absX > absY) event.preventDefault();
                return;
            }

            event.preventDefault();
            if (pinchStateRef.current || trackpadPinchRef.current || (!deltaX && !deltaY)) return;
            const current = viewportRef.current;
            const now = performance.now();
            const modifiers = Number(modifierZoom) * 2 + Number(event.shiftKey);
            const previous = wheelGestureRef.current?.modifiers === modifiers ? wheelGestureRef.current : null;
            const intent = canvasWheelIntent(event, previous, now, wheelBehavior, behavior.modifierWheelZoom, behavior.shiftWheelPan);
            wheelGestureRef.current = { intent, at: now, modifiers };

            if (intent === "pan") {
                const shiftToHorizontal = behavior.shiftWheelPan && event.shiftKey && absX < 1;
                const panX = shiftToHorizontal ? deltaY : deltaX;
                scheduleViewportChange({
                    x: current.x - panX,
                    y: current.y - (shiftToHorizontal ? 0 : deltaY),
                    k: current.k,
                }, true);
                return;
            }

            // A dock can move the canvas without causing a ResizeObserver notification.
            const rect = containerRef.current?.getBoundingClientRect();
            if (!rect || !deltaY) return;
            const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
            const precise = deltaMode === 0 && !event.metaKey && (event.ctrlKey || wheelBehavior === "zoom");
            const zoomDelta = precise ? TRACKPAD_PINCH_ZOOM_DELTA : WHEEL_ZOOM_DELTA;
            const factor = Math.pow(1.1, -deltaY / zoomDelta);
            const next = viewportAtPointScale(current, point, current.k * factor);
            if (next.k !== current.k) scheduleViewportChange(next, true);
        },
        [behavior.modifierWheelZoom, behavior.shiftWheelPan, containerRef, scheduleViewportChange, wheelBehavior],
    );

    const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
        if (!interactive) return;
        const target = event.target instanceof Element ? event.target : null;
        // AntD 浮层通过 Portal 渲染到节点 DOM 之外；若不统一排除，会被误判为画布空白并捕获指针。
        if (target?.closest(CANVAS_POINTER_IGNORE_SELECTOR)) return;
        const isBackgroundClick = !target?.closest("[data-node-id],[data-connection-id]");
        const isTouch = event.pointerType === "touch";
        if (event.button === 2) rightPannedRef.current = false;

        const pointerIntent = resolveCanvasPointerIntent({
            ...behavior,
            altKey: event.altKey,
            background: isBackgroundClick,
            boxSelectEnabled,
            button: event.button,
            ctrlKey: event.ctrlKey,
            metaKey: event.metaKey,
            pointerType: event.pointerType,
            shiftKey: event.shiftKey,
            spacePressed: spacePressedRef.current,
        });
        if (pointerIntent === "select") {
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            onCanvasMouseDown?.(event);
            return;
        }

        if (isTouch) {
            if (trackpadPinchRef.current) return;
            touchPointsRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
            if (touchPointsRef.current.size === 2) {
                const [[firstId, first], [secondId, second]] = Array.from(touchPointsRef.current.entries());
                event.preventDefault();
                event.currentTarget.setPointerCapture(firstId);
                event.currentTarget.setPointerCapture(secondId);
                const rect = event.currentTarget.getBoundingClientRect();
                pinchStateRef.current = {
                    pointerIds: [firstId, secondId],
                    distance: Math.max(Math.hypot(second.x - first.x, second.y - first.y), 1),
                    viewport: viewportRef.current,
                    point: { x: (first.x + second.x) / 2 - rect.left, y: (first.y + second.y) / 2 - rect.top },
                };
                cancelIdleCommit();
                panState.current.isPanning = false;
                interactingRef.current = true;
                setIsPanning(false);
                return;
            }

            if (!isBackgroundClick) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            if (!event.isPrimary) return;
            const current = viewportRef.current;
            cancelIdleCommit();
            interactingRef.current = true;
            panState.current = {
                isPanning: true,
                pointerId: event.pointerId,
                startX: event.clientX,
                startY: event.clientY,
                initialX: current.x,
                initialY: current.y,
                hasMoved: false,
            };
            setIsPanning(true);
            return;
        }

        if (pointerIntent === "pan") {
            const current = viewportRef.current;
            cancelIdleCommit();
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            interactingRef.current = true;
            panState.current = {
                isPanning: true,
                pointerId: event.pointerId,
                startX: event.clientX,
                startY: event.clientY,
                initialX: current.x,
                initialY: current.y,
                hasMoved: false,
            };
            setIsPanning(true);
        }

    };

    useEffect(() => {
        if (!interactive) return;
        const handlePointerMove = (event: PointerEvent) => {
            if (event.pointerType === "touch" && touchPointsRef.current.has(event.pointerId)) {
                touchPointsRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
                const pinch = pinchStateRef.current;
                if (pinch?.pointerIds.includes(event.pointerId)) {
                    const first = touchPointsRef.current.get(pinch.pointerIds[0]);
                    const second = touchPointsRef.current.get(pinch.pointerIds[1]);
                    const rect = containerRef.current?.getBoundingClientRect();
                    if (!first || !second || !rect) return;
                    event.preventDefault();
                    const point = { x: (first.x + second.x) / 2 - rect.left, y: (first.y + second.y) / 2 - rect.top };
                    const distance = Math.max(Math.hypot(second.x - first.x, second.y - first.y), 1);
                    scheduleViewportChange(viewportAtPointScale(pinch.viewport, pinch.point, pinch.viewport.k * distance / pinch.distance, point));
                    return;
                }
            }

            if (!panState.current.isPanning || panState.current.pointerId !== event.pointerId) return;

            const dx = event.clientX - panState.current.startX;
            const dy = event.clientY - panState.current.startY;
            if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
                panState.current.hasMoved = true;
                if (event.buttons & 2) rightPannedRef.current = true;
            }

            scheduleViewportChange({
                x: panState.current.initialX + dx,
                y: panState.current.initialY + dy,
                k: scaleRef.current,
            });
        };

        const handlePointerEnd = (event: PointerEvent) => {
            if (event.pointerType === "touch" && pinchStateRef.current?.pointerIds.includes(event.pointerId)) {
                pinchStateRef.current = null;
                touchPointsRef.current.clear();
                panState.current.isPanning = false;
                panState.current.pointerId = -1;
                finishViewportInteraction();
                setIsPanning(false);
                return;
            }

            if (event.pointerType === "touch") touchPointsRef.current.delete(event.pointerId);
            if (!panState.current.isPanning || panState.current.pointerId !== event.pointerId) return;

            if (event.type === "pointerup" && event.button !== 2 && !panState.current.hasMoved) {
                onCanvasDeselect?.();
            }
            panState.current.isPanning = false;
            panState.current.pointerId = -1;
            finishViewportInteraction();
            setIsPanning(false);
        };

        window.addEventListener("pointermove", handlePointerMove);
        window.addEventListener("pointerup", handlePointerEnd);
        window.addEventListener("pointercancel", handlePointerEnd);
        return () => {
            window.removeEventListener("pointermove", handlePointerMove);
            window.removeEventListener("pointerup", handlePointerEnd);
            window.removeEventListener("pointercancel", handlePointerEnd);
        };
    }, [interactive, containerRef, finishViewportInteraction, onCanvasDeselect, scheduleViewportChange]);

    useEffect(() => {
        const container = containerRef.current;
        if (!container || !interactive) return;
        const startTrackpadPinch = (event: Event) => {
            const target = event.target instanceof Element ? event.target : null;
            event.preventDefault();
            // WebKit can emit gesture events alongside touch pointer events.
            // Direct touch already has a pinch owner and midpoint.
            if (target?.closest(CANVAS_WHEEL_IGNORE_SELECTOR) || touchPointsRef.current.size || panState.current.isPanning) return;
            const { clientX, clientY } = event as TrackpadGestureEvent;
            const rect = container.getBoundingClientRect();
            cancelIdleCommit();
            trackpadPinchRef.current = { viewport: viewportRef.current, point: { x: clientX - rect.left, y: clientY - rect.top } };
            interactingRef.current = true;
        };
        const updateTrackpadPinch = (event: Event) => {
            event.preventDefault();
            const anchor = trackpadPinchRef.current;
            if (!anchor) return;
            const { clientX, clientY, scale } = event as TrackpadGestureEvent;
            if (!Number.isFinite(scale) || scale <= 0) return;
            const rect = container.getBoundingClientRect();
            const point = { x: clientX - rect.left, y: clientY - rect.top };
            scheduleViewportChange(viewportAtPointScale(anchor.viewport, anchor.point, anchor.viewport.k * scale, point));
        };
        const endTrackpadPinch = (event: Event) => {
            if (event.type === "gestureend") event.preventDefault();
            if (!trackpadPinchRef.current) return;
            trackpadPinchRef.current = null;
            finishViewportInteraction();
        };
        const options = { passive: false, capture: true };
        container.addEventListener("wheel", handleWheel, options);
        // macOS Safari and WKWebView expose trackpad magnification as GestureEvent.
        container.addEventListener("gesturestart", startTrackpadPinch, options);
        container.addEventListener("gesturechange", updateTrackpadPinch, options);
        container.addEventListener("gestureend", endTrackpadPinch, options);
        window.addEventListener("blur", endTrackpadPinch);
        return () => {
            container.removeEventListener("wheel", handleWheel, options);
            container.removeEventListener("gesturestart", startTrackpadPinch, options);
            container.removeEventListener("gesturechange", updateTrackpadPinch, options);
            container.removeEventListener("gestureend", endTrackpadPinch, options);
            window.removeEventListener("blur", endTrackpadPinch);
        };
    }, [interactive, containerRef, cancelIdleCommit, finishViewportInteraction, handleWheel, scheduleViewportChange]);

    return (
        <div
            ref={containerRef}
            data-canvas-viewport
            data-canvas-lod-dom-hidden={lodDomHidden ? "true" : undefined}
            data-canvas-space-pressed={isSpacePressed ? "true" : undefined}
            data-canvas-pan-state={isSpacePressed || !blankDragSelects ? "grab" : undefined}
            className={`relative h-full w-full select-none overflow-hidden touch-none ${isSpacePressed || !blankDragSelects ? "cursor-grab" : "canvas-cursor-select"}`}
            style={{
                background: behavior.backgroundColor || resolvedAppearance.background,
                backgroundImage: behavior.backgroundGlow ? "radial-gradient(ellipse at 50% 44%, color-mix(in srgb, var(--foreground) 8%, transparent), transparent 70%)" : undefined,
                overscrollBehavior: "none",
                "--canvas-live-x": `${viewport.x}px`,
                "--canvas-live-y": `${viewport.y}px`,
                "--canvas-live-scale": viewport.k,
                "--canvas-live-inverse-scale": 1 / Math.max(viewport.k, 0.05),
                "--canvas-committed-scale": viewport.k,
                "--canvas-live-scale-ratio": 1,
            } as React.CSSProperties}
            onPointerDown={handlePointerDown}
            onDoubleClick={(event) => {
                const target = event.target instanceof Element ? event.target : null;
                if (interactive && behavior.doubleClickCreate && !target?.closest("[data-node-id],[data-connection-id],[data-canvas-no-zoom]")) onCanvasDoubleClick?.(event);
            }}
            onPointerUp={(event) => {
                if (interactive && behavior.rightDragPan && event.button === 2 && panState.current.pointerId === event.pointerId && !rightPannedRef.current) {
                    panState.current.isPanning = false;
                    panState.current.pointerId = -1;
                    finishViewportInteraction();
                    setIsPanning(false);
                    onContextMenu?.(event);
                }
            }}
            onContextMenu={(event) => {
                const target = event.target instanceof Element ? event.target : null;
                if (behavior.rightDragPan && event.button === 2 && !target?.closest("[data-node-id],[data-connection-id]")) {
                    event.preventDefault();
                    return;
                }
                onContextMenu?.(event);
            }}
            onDragEnter={onFileDragEnter}
            onDragLeave={onFileDragLeave}
            onDragOver={(event) => {
                event.preventDefault();
                onFileDragOver?.(event);
            }}
            onDrop={onDrop}
        >
            <CanvasGrid gridRef={gridRef} appearance={appearance} colorTheme={resolvedAppearance.baseTheme} gridSpacing={behavior.gridSpacing} mode={gridMode} />
            {graphicsLayer}
            <div
                data-canvas-world-layer
                className="canvas-world-layer absolute origin-top-left"
                // Preserve the CSS transform before the live layout effect runs,
                // including engines that ignore non-inheriting @property rules.
                style={{ "--canvas-live-x": `${viewport.x}px`, "--canvas-live-y": `${viewport.y}px` } as React.CSSProperties}
            >
                <div data-canvas-world-raster-layer className="canvas-world-raster-layer absolute origin-top-left" style={{ "--canvas-committed-scale": viewport.k } as React.CSSProperties}>
                    {children}
                </div>
            </div>
            {/* Pointer capture keeps the gesture on the viewport. A small,
                transparent hit surface changes the cursor without restyling
                every descendant of the viewport or document body. */}
            <div aria-hidden data-canvas-pan-cursor className="absolute inset-0 z-[var(--z-node-toolbar)] cursor-grabbing" style={{ pointerEvents: isPanning ? "auto" : "none" }} />
        </div>
    );
}

function CanvasGrid({ gridRef, appearance, colorTheme, gridSpacing, mode }: { gridRef: React.Ref<HTMLDivElement>; appearance?: CanvasAppearance; colorTheme: CanvasColorTheme; gridSpacing: number; mode: CanvasBackgroundMode }) {
    if (mode === "blank") return null;
    const gridColor = resolveCanvasGridColor(appearance, colorTheme, mode);
    const dots = mode === "dots";
    const spacing = dots ? "var(--canvas-grid-spacing, 21.2px)" : `${48 * gridSpacing / canvasBehaviorDefaults.gridSpacing}px`;
    const dotRadius = "var(--canvas-dot-radius, 0.73px)";

    return (
        <div
            ref={gridRef}
            aria-hidden
            data-canvas-grid-layer
            className="pointer-events-none absolute"
            style={{
                inset: 0,
                backgroundImage: dots
                    ? `radial-gradient(circle, ${gridColor} calc(${dotRadius} * 0.7), transparent ${dotRadius})`
                    : `linear-gradient(${gridColor} 1px, transparent 1px), linear-gradient(90deg, ${gridColor} 1px, transparent 1px)`,
                backgroundSize: `${spacing} ${spacing}`,
                backgroundPosition: dots ? "var(--canvas-grid-position)" : undefined,
                opacity: dots ? "var(--canvas-dot-opacity, 0.71)" : 0.46,
            }}
        />
    );
}

function wheelDeltaToPixels(delta: number, deltaMode: number) {
    if (deltaMode === 1) return delta * 16;
    if (deltaMode === 2) return delta * 720;
    return delta;
}

function dotGridEase(value: number, min: number, max: number) {
    const t = Math.min(1, Math.max(0, (value - min) / (max - min)));
    return t * t * (3 - 2 * t);
}
