import { animate } from "motion";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
    canvasNodeDragGeometry, subscribeCanvasGraphicsViewportPreview, subscribeCanvasNodeDragPreview,
    type CanvasNodeDragPreview,
} from "@/lib/canvas/canvas-live-viewport";
import type { CanvasNodeData, Position, ViewportTransform } from "@/types/canvas";
import { AgentAvatar } from "./canvas-agent-avatar";
import { CanvasAgentRadar } from "./canvas-agent-radar";
import { CanvasAgentInlineSteer } from "./canvas-agent-inline-steer";
import {
    AGENT_DONE_HOLD_MS, AGENT_FLIGHT_MS, AGENT_HOP_MS, AGENT_STAGGER_MS, AGENT_WIND_UP_MS,
    agentFlightFrame, layoutCanvasAgentPlaceholders, type AgentNodeBounds, type CanvasAgentWork,
} from "./canvas-agent-motion";
import "./agent-flight-overlay.css";

type Props = {
    containerRef: RefObject<HTMLDivElement | null>;
    viewportRef: RefObject<ViewportTransform>;
    nodes: ReadonlyMap<string, CanvasNodeData>;
    work: readonly CanvasAgentWork[];
    getCanvasCenter: () => Position;
    revealPoint: (point: Position) => boolean;
    onSteer?: (item: CanvasAgentWork, instruction: string, requestId: string) => Promise<void>;
};

const RADIUS = 13;
const ABOVE_CARD = 8;
const DONE_FADE_MS = 200;
const SOURCE_WAIT_MS = 350;
const DELIVERY_WAIT_MS = 650;
const reducedMotionQuery = "(prefers-reduced-motion: reduce)";

type Layers = { canvas: HTMLDivElement; local: HTMLDivElement; flight: HTMLDivElement };
type Anchor = { id: string; bounds: AgentNodeBounds; element: HTMLElement | null; node?: CanvasNodeData };

export function AgentFlightOverlay(props: Props) {
    const [layers, setLayers] = useState<Layers | null>(null);
    useLayoutEffect(() => {
        const viewport = props.containerRef.current;
        if (!viewport) return;
        const local = document.createElement("div");
        const flight = document.createElement("div");
        local.className = "canvas-agent-motion-local";
        flight.className = "canvas-agent-motion-flight";
        viewport.append(local);
        document.body.append(flight);
        setLayers({ canvas: viewport, local, flight });
        return () => {
            local.remove();
            flight.remove();
        };
    }, [props.containerRef]);

    return layers ? <CanvasAgentMotionScene {...props} layers={layers} /> : null;
}

function badgeKey(item: CanvasAgentWork) {
    return JSON.stringify([item.key, item.revision]);
}

function CanvasAgentMotionScene({ layers, work, nodes, viewportRef, getCanvasCenter, revealPoint, onSteer }: Props & { layers: Layers }) {
    const previous = useRef<ReadonlyMap<string, AgentNodeBounds>>(new Map());
    const [ghosts, setGhosts] = useState<ReadonlyMap<string, AgentNodeBounds>>(previous.current);
    const revealOwner = useRef<string | null>(null);
    const nextLaunchAt = useRef(0);
    const [openSteer, setOpenSteer] = useState<string | null>(null);
    const closeSteer = useCallback((key: string) => {
        setOpenSteer(open => open === key ? null : open);
    }, []);
    useLayoutEffect(() => {
        const layout = layoutCanvasAgentPlaceholders(work, previous.current, nodes, getCanvasCenter());
        if (layout.size === previous.current.size && Array.from(layout).every(([key, value]) => previous.current.get(key) === value)) return;
        previous.current = layout;
        setGhosts(layout);
    }, [work, nodes, getCanvasCenter]);
    useLayoutEffect(() => {
        if (openSteer && (!onSteer || !work.some(item => item.phase && item.phase !== "done" && badgeKey(item) === openSteer))) {
            closeSteer(openSteer);
        }
    }, [work, onSteer, openSteer, closeSteer]);

    const world = layers.canvas.querySelector("[data-canvas-world-raster-layer]");
    return <>
        {createPortal(<CanvasAgentRadar work={work} nodes={nodes} placeholders={ghosts} revealPoint={revealPoint} />, layers.local)}
        {world && createPortal(<AnimatePresence>{work.map(({ key, placeholder, taskId }) => {
            const box = ghosts.get(key);
            return placeholder && box ? <motion.div key={key} className="canvas-agent-motion-placeholder"
                data-agent-placeholder={taskId} data-agent-placeholder-key={key}
                initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.16 }}
                style={{ left: box.position.x, top: box.position.y, width: box.width, height: box.height }}>
                <span>{placeholder.title}</span>
            </motion.div> : null;
        })}</AnimatePresence>, world)}
        {work.filter(item => item.phase).map(item => <CanvasNodeAgentBadge
            key={badgeKey(item)}
            item={item}
            layers={layers}
            nodes={nodes}
            ghost={item.placeholder ? ghosts.get(item.key) : undefined}
            viewportRef={viewportRef}
            onSteer={onSteer}
            steerOpen={openSteer === badgeKey(item)}
            openSteer={setOpenSteer}
            closeSteer={closeSteer}
            requestReveal={(point) => {
                if (revealOwner.current === item.key) return true;
                if (revealOwner.current || layers.canvas.dataset.canvasViewportInteracting === "true" ||
                    layers.canvas.dataset.canvasNodeDragging === "true") return false;
                if (!revealPoint(point)) return false;
                revealOwner.current = item.key;
                return true;
            }}
            releaseReveal={() => {
                if (revealOwner.current === item.key) revealOwner.current = null;
            }}
            nextLaunch={() => {
                const time = Math.max(performance.now(), nextLaunchAt.current);
                nextLaunchAt.current = time + AGENT_STAGGER_MS;
                return time;
            }}
        />)}
    </>;
}

function sourceIcon({ taskId, projectId }: CanvasAgentWork) {
    const icons = document.querySelectorAll<HTMLElement>(`[data-agent-source-id="${CSS.escape(taskId)}"]`);
    return Array.from(icons).find(element => element.dataset.agentSourceProjectId === projectId);
}

function edgePoint(bounds: AgentNodeBounds) {
    return { x: bounds.position.x + bounds.width / 2, y: bounds.position.y };
}

function anchorRect(anchor: Anchor, canvas: DOMRect, viewport: ViewportTransform, drag: CanvasNodeDragPreview | null) {
    if (anchor.element?.isConnected) return anchor.element.getBoundingClientRect();
    const bounds = anchor.node ? canvasNodeDragGeometry(anchor.node, drag) : anchor.bounds;
    return new DOMRect(
        canvas.left + viewport.x + bounds.position.x * viewport.k,
        canvas.top + viewport.y + bounds.position.y * viewport.k,
        bounds.width * viewport.k,
        bounds.height * viewport.k,
    );
}

function badgePoint({ left, top, width }: DOMRect): Position {
    return { x: left + width / 2, y: top - ABOVE_CARD };
}

function inView(point: Position, rect: DOMRect) {
    return point.x >= rect.left + RADIUS && point.x <= rect.right - RADIUS &&
        point.y >= rect.top + RADIUS && point.y <= rect.bottom - RADIUS;
}

type BadgeProps = {
    item: CanvasAgentWork;
    layers: Layers;
    nodes: Props["nodes"];
    ghost?: AgentNodeBounds;
    viewportRef: Props["viewportRef"];
    requestReveal: (point: Position) => boolean;
    releaseReveal: () => void;
    nextLaunch: () => number;
    onSteer?: Props["onSteer"];
    steerOpen: boolean;
    openSteer: (key: string) => void;
    closeSteer: (key: string) => void;
};

function CanvasNodeAgentBadge(props: BadgeProps) {
    const { item, layers } = props;
    const [host] = useState(() => {
        const element = document.createElement("div");
        element.className = "canvas-agent-motion-badge";
        element.dataset.agentBadge = item.taskId;
        element.dataset.motionState = "waiting";
        return element;
    });
    const glowRef = useRef<HTMLDivElement>(null);
    const spriteRef = useRef<HTMLDivElement>(null);
    const current = useRef(props);
    const wake = useRef<() => void>(() => {});
    const [role, setRole] = useState(item.role);
    const [landed, setLanded] = useState(false);
    useLayoutEffect(() => {
        current.current = props;
        wake.current();
    });

    useLayoutEffect(() => {
        const media = window.matchMedia(reducedMotionQuery);
        const sprite = spriteRef.current!;
        const glow = glowRef.current!;
        const created = performance.now();
        let raf = 0;
        let drag: CanvasNodeDragPreview | null = null;
        let source: HTMLElement | undefined;
        let sourcePulse: Animation | undefined;
        let availableAt = 0;
        let windupUntil = 0;
        let cameraUntil = 0;
        let settled: Anchor | undefined;
        let lastTarget: Anchor | undefined;
        let flight: { from: Position; target: Anchor; started: number; length: number; scale: number } | undefined;
        let completionAt: number | undefined;
        let awaitingDeliveryAt: number | undefined;
        let hasWorked = false;
        let finished = false;

        function findNodeAnchor(id: string): Anchor | undefined {
            const node = current.current.nodes.get(id);
            if (!node) return;
            const element = layers.canvas.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`);
            return { id, bounds: node, element, node };
        }

        function findAnchor(): Anchor | undefined {
            const { item, ghost } = current.current;
            const target = item.targetNodeId ? findNodeAnchor(item.targetNodeId) : undefined;
            if (target) return target;
            return ghost ? {
                id: item.key,
                bounds: ghost,
                element: layers.canvas.querySelector<HTMLElement>(`[data-agent-placeholder-key="${CSS.escape(item.key)}"]`),
            } : undefined;
        }

        function refreshParkedAnchor(anchor: Anchor): Anchor {
            return anchor.node ? findNodeAnchor(anchor.id) ?? anchor : anchor;
        }

        function draw(point: Position, canvasRect: DOMRect, scale = 1, flying = false) {
            const layer = flying ? layers.flight : layers.local;
            if (host.parentNode !== layer) layer.append(host);
            const x = point.x - (flying ? 0 : canvasRect.left);
            const y = point.y - (flying ? 0 : canvasRect.top);
            const transform = `translate3d(${x}px, ${y}px, 0) scale(${scale})`;
            if (host.style.transform !== transform) host.style.transform = transform;
        }

        function park(target: Anchor, rect: DOMRect, canvasRect: DOMRect, moved: boolean) {
            const point = badgePoint(rect);
            draw(point, canvasRect);
            setLanded(inView(point, canvasRect));
            if (moved) host.dataset.motionState = "landed";
            host.dataset.agentTarget = target.id;
            settled = target;
            if (moved) {
                glow.getAnimations().forEach(animation => animation.cancel());
                if (!media.matches) {
                    animate(sprite, { scale: [1.12, 1], y: [3, 0] }, { type: "spring", stiffness: 320, damping: 22 });
                    glow.animate([{ opacity: 0.68 }, { opacity: 0 }], { duration: 600, easing: "ease-out" });
                }
            }
            if (glow.getAnimations().length) {
                Object.assign(glow.style, {
                    left: `${rect.left - point.x}px`, top: `${rect.top - point.y}px`,
                    width: `${rect.width}px`, height: `${rect.height}px`,
                });
            }
        }

        function dispatchSource() {
            const icon = sourceIcon(current.current.item);
            const rect = icon?.getBoundingClientRect();
            if (!icon || !rect?.width || !rect.height || icon.dataset.role === "reviewer") return;
            const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
            if (!hit || !icon.parentElement?.contains(hit)) return;
            source = icon;
            source.dataset.agentDispatched = "true";
            const sourceRole = source.dataset.role;
            if (sourceRole && sourceRole !== "reviewer") setRole(sourceRole as CanvasAgentWork["role"]);
            return rect;
        }

        function schedule() {
            if (!raf && !finished) raf = requestAnimationFrame((now) => {
                raf = 0;
                tick(now);
            });
        }

        function finish() {
            finished = true;
            sourcePulse?.cancel();
            if (source) delete source.dataset.agentDispatched;
            current.current.releaseReveal();
            host.remove();
        }

        function tick(now: number) {
            if (!layers.canvas.isConnected || finished) return;
            const { item, viewportRef } = current.current;
            const done = item.phase === "done";
            if (done && !hasWorked) {
                finish();
                return;
            }
            hasWorked = true;
            const target = findAnchor();
            if (target) lastTarget = target;
            const canvasRect = layers.canvas.getBoundingClientRect();
            // Retarget after landing. Replacing a draft midway through its flight may
            // put the real node in a completely different part of the canvas.
            const currentAnchor = flight && target?.id !== flight.target.id
                ? flight.target
                : target ?? settled ?? lastTarget;
            const rect = currentAnchor ? anchorRect(currentAnchor, canvasRect, viewportRef.current, drag) : undefined;
            if (!currentAnchor || !rect || !canvasRect.width || !canvasRect.height) {
                if (done) finish();
                return;
            }
            const point = badgePoint(rect);
            const moves = Boolean(target && settled?.id !== target.id);
            if (settled && !moves && !flight) {
                park(currentAnchor, rect, canvasRect, false);
                if (!done) return;
                awaitingDeliveryAt ??= now;
                if (item.targetNodeId && !target && now - awaitingDeliveryAt < DELIVERY_WAIT_MS) {
                    schedule();
                    return;
                }
                completionAt ??= now;
                host.dataset.motionState = now < completionAt + AGENT_DONE_HOLD_MS ? "done" : "leaving";
                if (now >= completionAt + AGENT_DONE_HOLD_MS + DONE_FADE_MS) finish();
                else schedule();
                return;
            }

            if (flight) {
                const progress = media.matches ? 1 : Math.min(1, (now - flight.started) / flight.length);
                if (progress < 1) {
                    const frame = agentFlightFrame(flight.from, point, progress, flight.length === AGENT_HOP_MS);
                    const size = flight.scale + (1 - flight.scale) * Math.min(1, progress * 2);
                    draw(frame, canvasRect, frame.scale * size, true);
                    schedule();
                    return;
                }
                flight = undefined;
                park(currentAnchor, rect, canvasRect, true);
                current.current.releaseReveal();
                if (done || (target && target.id !== currentAnchor.id)) schedule();
                return;
            }

            if (now < cameraUntil) {
                schedule();
                return;
            }
            if (target && !cameraUntil && !inView(point, canvasRect)) {
                if (!current.current.requestReveal(edgePoint(target.bounds))) {
                    schedule();
                    return;
                }
                cameraUntil = now + (media.matches ? 1 : 235);
                schedule();
                return;
            }
            if (!availableAt && !settled) availableAt = current.current.nextLaunch();
            if (now < availableAt) {
                schedule();
                return;
            }
            if (!settled && !windupUntil) {
                const icon = dispatchSource();
                if (icon && !media.matches) {
                    sourcePulse = source!.animate([{ transform: "scale(1)" }, { transform: "scale(.85)" }],
                        { duration: AGENT_WIND_UP_MS, easing: "ease-out", fill: "forwards" });
                    windupUntil = now + AGENT_WIND_UP_MS;
                } else if (!icon && !media.matches && now < created + SOURCE_WAIT_MS) {
                    schedule();
                    return;
                }
            }
            if (now < windupUntil) {
                schedule();
                return;
            }

            const origin = source?.isConnected ? source.getBoundingClientRect() : undefined;
            const from = settled
                ? badgePoint(anchorRect(refreshParkedAnchor(settled), canvasRect, viewportRef.current, drag))
                : origin?.width ? { x: origin.left + origin.width / 2, y: origin.top + origin.height / 2 } : undefined;
            sourcePulse?.cancel();
            cameraUntil = 0;
            if (!from || media.matches) {
                park(currentAnchor, rect, canvasRect, true);
                host.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150 });
                current.current.releaseReveal();
                if (done) schedule();
                return;
            }
            flight = {
                from, target: currentAnchor, started: now,
                length: settled ? AGENT_HOP_MS : AGENT_FLIGHT_MS,
                scale: settled || !origin ? 1 : origin.width / (RADIUS * 2),
            };
            host.dataset.motionState = settled ? "hopping" : "flying";
            setLanded(false);
            draw(from, canvasRect, flight.scale, true);
            schedule();
        }

        // Anchored badges only wake when their node, viewport, or current event changes.
        function updateAnchor() {
            if (finished) return;
            if (settled && !flight && !completionAt && host.dataset.motionState === "landed") {
                const latest = findAnchor();
                // Keep following the current card while a new target waits for the camera.
                const parked = latest?.id === settled.id ? latest : refreshParkedAnchor(settled);
                const canvasRect = layers.canvas.getBoundingClientRect();
                park(parked, anchorRect(parked, canvasRect, current.current.viewportRef.current, drag), canvasRect, false);
                if (latest?.id === parked.id) return;
            }
            schedule();
        }

        wake.current = () => {
            // A retry may keep the same task and revision. A terminal frame
            // removes its host, but React can still reuse this badge.
            if (current.current.item.phase !== "done" && (finished || awaitingDeliveryAt !== undefined)) {
                completionAt = awaitingDeliveryAt = undefined;
                if (finished) {
                    finished = hasWorked = false;
                    settled = lastTarget = flight = undefined;
                    source = undefined;
                    availableAt = windupUntil = cameraUntil = 0;
                    setLanded(false);
                }
                host.dataset.motionState = settled ? "landed" : "waiting";
            }
            schedule();
        };
        const stopViewport = subscribeCanvasGraphicsViewportPreview(layers.canvas, updateAnchor);
        const stopDrag = subscribeCanvasNodeDragPreview(layers.canvas, preview => {
            drag = preview;
            updateAnchor();
        });
        const resizeObserver = new ResizeObserver(updateAnchor);
        resizeObserver.observe(layers.canvas);
        const insertObserver = new MutationObserver(schedule);
        const world = layers.canvas.querySelector("[data-canvas-world-raster-layer]");
        if (world) insertObserver.observe(world, { childList: true });
        window.addEventListener("resize", updateAnchor);
        media.addEventListener("change", schedule);
        schedule();

        return () => {
            cancelAnimationFrame(raf);
            finish();
            stopViewport();
            stopDrag();
            insertObserver.disconnect();
            resizeObserver.disconnect();
            window.removeEventListener("resize", updateAnchor);
            media.removeEventListener("change", schedule);
            wake.current = () => {};
        };
    }, [host, layers]);

    const avatar = <AgentAvatar role={role} state={item.phase === "done" ? "completed" : "running"} />;
    const steer = item.phase !== "done" && item.role !== "reviewer" ? props.onSteer : undefined;
    return createPortal(<>
        <div ref={glowRef} className="canvas-agent-motion-glow" aria-hidden="true" />
        <div className="canvas-agent-motion-sprite" ref={spriteRef}>
            {steer ? <CanvasAgentInlineSteer
                item={item} identity={badgeKey(item)} anchor={host} canvas={layers.canvas} layer={layers.flight}
                landed={landed} open={props.steerOpen} onOpen={props.openSteer} onClose={props.closeSteer}
                onSubmit={steer}
            >{avatar}</CanvasAgentInlineSteer> : avatar}
        </div>
        <span className="canvas-agent-motion-bubble" role="status">
            <span key={item.bubbleText}>{item.bubbleText}</span>
        </span>
    </>, host);
}
