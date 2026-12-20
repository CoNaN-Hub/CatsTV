import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { agentFlightFrame, AGENT_FLIGHT_MS } from "@/components/canvas/canvas-agent-motion";
import { isNodeHiddenByCollapsedFrame } from "@/lib/canvas/canvas-frame";
import {
    canvasNodeDragGeometry, subscribeCanvasGraphicsViewportPreview, subscribeCanvasNodeDragPreview,
    type CanvasNodeDragPreview,
} from "@/lib/canvas/canvas-live-viewport";
import { isHiddenBatchChild } from "@/lib/canvas/canvas-project-domain";
import { getCanvasNodesBounds } from "@/lib/canvas/canvas-viewport";
import { useCanvasBehaviorStore } from "@/stores/canvas/use-canvas-behavior-store";
import type { CanvasNodeData, ViewportTransform } from "@/types/canvas";
import { CrewCat } from "./canvas-crew-cat";
import type { CrewJob } from "./canvas-crew-jobs";
import type { CrewSnapshot } from "./canvas-crew-state";
import type { useCanvasViewportState } from "./use-canvas-viewport-state";

type Props = {
    crew: CrewSnapshot;
    nodes: CanvasNodeData[];
    viewportState: Pick<ReturnType<typeof useCanvasViewportState>, "containerRef" | "viewportRef" | "viewport" | "size">;
    cards: readonly { node: CanvasNodeData }[];
    onFitEmpty?: (nodes: CanvasNodeData[], maxScale: number) => void;
};

// Only the first live draft on an empty canvas is allowed to reveal newly
// written nodes. Never follow old history or override the user's navigation.
function useEmptyCanvasFraming({ crew, nodes, viewportState, onFitEmpty }: Props) {
    const frame = useRef<{ id: string; active: boolean; count: number } | undefined>(undefined);
    const { containerRef, viewportRef, size } = viewportState;
    useLayoutEffect(() => {
        const host = containerRef.current;
        const id = crew.liveId;
        if (!host || !id || !onFitEmpty) { frame.current = undefined; return; }
        if (frame.current?.id !== id) frame.current = { id, active: !nodes.length, count: 0 };
        const session = frame.current;
        if (!session.active) return;
        const stop = () => { session.active = false; };
        if (nodes.length > session.count) {
            const written = new Set(crew.live?.jobs.map(job => job.nodeId));
            if (nodes.every(node => written.has(node.id))) {
                session.count = nodes.length;
                const bounds = getCanvasNodesBounds(nodes);
                const { x, y, k } = viewportRef.current;
                if (bounds && size.width > 176 && size.height > 176 && (
                    x + bounds.left * k < 24 || x + bounds.right * k > size.width - 24 ||
                    y + bounds.top * k < 88 || y + bounds.bottom * k > size.height - 72
                )) onFitEmpty(nodes, Math.min(1, k));
            }
        }
        host.addEventListener("pointerdown", stop, true);
        host.addEventListener("wheel", stop, { capture: true, passive: true });
        document.addEventListener("keydown", stop, true);
        return () => {
            host.removeEventListener("pointerdown", stop, true);
            host.removeEventListener("wheel", stop, true);
            document.removeEventListener("keydown", stop, true);
        };
    }, [containerRef, viewportRef, size, nodes, crew.liveId, crew.live, onFitEmpty]);
}

// Only acknowledge writes seen during this session, including a final write
// that becomes visible after the last streamed event. Never replay history.
function useDeliveries(crew: CrewSnapshot) {
    const current = useRef<{ id: string; seen: Set<string> } | undefined>(undefined);
    const [delivery, setDelivery] = useState(new Map<string, CrewJob>());
    useLayoutEffect(() => {
        if (crew.live && crew.liveId !== current.current?.id) {
            current.current = crew.liveId ? { id: crew.liveId, seen: new Set() } : undefined;
            if (delivery.size) setDelivery(new Map());
        }
        const run = current.current;
        if (!run) return;
        const jobs = crew.live?.jobs ?? crew.turns.get(run.id)?.jobs ?? [];
        const newlyWritten = new Map<string, CrewJob>();
        for (const job of jobs) {
            if (!job.nodeId || job.state !== "done" || run.seen.has(job.nodeId)) continue;
            run.seen.add(job.nodeId);
            if (!crew.badges.has(job.nodeId)) newlyWritten.set(job.nodeId, job);
        }
        const valid = new Set(jobs.filter(job => job.state === "done").map(job => job.nodeId));
        if (newlyWritten.size || [...delivery.keys()].some(id => !valid.has(id))) {
            setDelivery(before => new Map([...Array.from(before).filter(([id]) => valid.has(id)), ...newlyWritten]));
        }
    }, [crew, delivery]);
    // The agent can still be checking its edits. Keep the receipt still
    // throughout the live turn and start its exit only after settlement.
    useLayoutEffect(() => {
        if (crew.liveId || !delivery.size) return;
        const timer = window.setTimeout(() => setDelivery(new Map()), AGENT_FLIGHT_MS + 950);
        return () => window.clearTimeout(timer);
    }, [delivery, crew.liveId]);
    return delivery;
}

function flyIn(element: HTMLElement, role: CrewJob["role"]) {
    if (!element.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const target = element.getBoundingClientRect();
    const origin = document.querySelector(`.canvas-assistant-thinking[data-live="true"] [data-crew-source="${role}"] .canvas-crew-cat`)
        ?? document.querySelector(".super-agent-face[data-live]");
    const source = origin?.getBoundingClientRect();
    const from = source?.width && source.bottom > 0 && source.top < window.innerHeight
        ? { x: source.left + source.width / 2 - target.left - target.width / 2, y: source.top + source.height / 2 - target.top - target.height / 2 }
        : { x: -98, y: 24 };
    const end = { x: 0, y: 0 };
    const direction = from.x < 0 ? 1 : -1;
    // Animate the inner layer only. Its parent continues to track camera and
    // drag changes on the same frames as the actual node.
    const frames = Array.from({ length: 31 }, (_, i) => {
        const t = i / 30;
        const { x, y, scale } = agentFlightFrame(from, end, t, Math.abs(from.x) < 240);
        const tilt = Math.sin(t * Math.PI * 1.8) * (1 - t) * direction * 24;
        return {
            transform: `translate3d(${x}px,${y}px,0) scale(${scale * (0.58 + 0.42 * t)}) rotate(${tilt}deg)`,
            opacity: Math.min(1, t * 4),
        };
    });
    const animations = [element.animate(frames, AGENT_FLIGHT_MS)];
    element.parentElement?.querySelectorAll<HTMLElement>(".canvas-crew-trail").forEach((dot, i) => {
        animations.push(dot.animate(frames.map((frame, index) => ({
            ...frame, opacity: frame.opacity * Math.min(1, (30 - index) / 9) * (0.67 - i * 0.12),
        })), { duration: AGENT_FLIGHT_MS, delay: (i + 1) * 30 }));
    });
    return () => animations.forEach(animation => animation.cancel());
}

function NodeCat({ job, node, raised, viewportState }: {
    job: CrewJob; node: CanvasNodeData; raised: boolean; viewportState: Props["viewportState"];
}) {
    const anchor = useRef<HTMLDivElement>(null);
    const face = useRef<HTMLDivElement>(null);
    const drag = useRef<CanvasNodeDragPreview | null>(null);
    const { containerRef, viewportRef, viewport, size } = viewportState;
    const role = job.role;
    const animate = useCanvasBehaviorStore(state => state.settings.nodeAnimation);
    useLayoutEffect(() => {
        const host = containerRef.current;
        const element = anchor.current;
        if (!host || !element) return;
        let camera = viewportRef.current;
        // Canvas titles are fixed-size even when their nodes zoom out.
        // Reserve room for the icon and title without reading layout on pan.
        const titleWidth = Math.min(240, 30 + Array.from(node.title ?? "").length * 13);
        const place = (next: ViewportTransform) => {
            camera = next;
            const bounds = canvasNodeDragGeometry(node, drag.current);
            const width = bounds.width * next.k;
            const right = next.x + bounds.position.x * next.k + width;
            const top = next.y + bounds.position.y * next.k;
            const x = right - Math.min(width * 0.5, Math.max(24, Math.min(width * 0.13, 55)));
            const overTitle = x - 24 < right - width + titleWidth;
            const y = top - (raised || overTitle ? 48 : 10);
            const visible = width >= 42 && x > 0 && x < size.width && y > -10 && y < size.height;
            element.hidden = !visible;
            if (visible) element.style.transform = `translate3d(${x}px,${y}px,0)`;
        };
        place(camera);
        const cameraOff = subscribeCanvasGraphicsViewportPreview(host, place);
        const dragOff = subscribeCanvasNodeDragPreview(host, next => { drag.current = next; place(camera); });
        return () => { cameraOff(); dragOff(); };
    }, [node, raised, viewport, viewportRef, containerRef, size.width, size.height]);

    useLayoutEffect(() => {
        const target = anchor.current;
        const element = face.current;
        if (!animate || !element || !target) return;
        if (!target.hidden) return flyIn(element, role);
        // A first write can start outside the viewport. Let the existing
        // camera reveal it before measuring the destination of the flight.
        let cancel: (() => void) | undefined;
        const observer = new IntersectionObserver(entries => {
            if (!entries.some(entry => entry.isIntersecting)) return;
            observer.disconnect();
            cancel = flyIn(element, role);
        });
        observer.observe(target);
        return () => { observer.disconnect(); cancel?.(); };
    }, [animate, role]);

    return <div className="canvas-crew-anchor" ref={anchor} data-node={node.id} data-state={job.state} data-role={role} data-motion={animate}>
        <i className="canvas-crew-trail"/><i className="canvas-crew-trail"/><i className="canvas-crew-trail"/>
        <div ref={face} className="canvas-crew-flight"><CrewCat job={job}/></div>
    </div>;
}

export function CanvasCrewOverlay(props: Props) {
    const { crew, nodes, viewportState, cards } = props;
    useEmptyCanvasFraming(props);
    const delivery = useDeliveries(crew);
    const displayed = useMemo(() => {
        if (!crew.badges.size && !delivery.size) return [];
        const jobs = new Map([...delivery, ...crew.badges]);
        return nodes.flatMap(node => {
            const job = jobs.get(node.id);
            if (!job || isNodeHiddenByCollapsedFrame(node, nodes) || isHiddenBatchChild(node, nodes)) return [];
            return [{ node, job }];
        });
    }, [crew.badges, delivery, nodes]);
    if (!displayed.length) return null;
    return <div className="canvas-crew-layer" data-settled={!crew.liveId} aria-hidden="true">
        {displayed.map(({ node, job }) => <NodeCat key={job.role + ":" + node.id} job={job} node={node}
            raised={cards.some(card => card.node.id === node.id)} viewportState={viewportState}/>)}
    </div>;
}
