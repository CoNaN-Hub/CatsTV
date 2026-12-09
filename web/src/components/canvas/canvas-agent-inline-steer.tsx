import { X } from "lucide-react";
import { nanoid } from "nanoid";
import { useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import type { CanvasAgentWork } from "./canvas-agent-motion";

type Props = {
    item: CanvasAgentWork;
    identity: string;
    anchor: HTMLElement;
    canvas: HTMLElement;
    layer: HTMLElement;
    landed: boolean;
    open: boolean;
    onOpen: (key: string) => void;
    onClose: (key: string) => void;
    onSubmit: (item: CanvasAgentWork, instruction: string, requestId: string) => Promise<void>;
    children: ReactNode;
};

function stop(event: SyntheticEvent) {
    event.stopPropagation();
}

const isolatedInteraction = {
    onPointerDown: stop,
    onPointerUp: stop,
    onMouseDown: stop,
    onMouseUp: stop,
    onDoubleClick: stop,
    onContextMenu: stop,
    onWheel: stop,
    onKeyUp: stop,
};

const EDGE = 8;
const BADGE_GAP = 19;

function positionEditor(panel: HTMLElement, anchor: HTMLElement, canvas: HTMLElement) {
    const viewport = canvas.getBoundingClientRect();
    const badge = anchor.getBoundingClientRect();
    const left = Math.max(0, viewport.left) + EDGE;
    const right = Math.min(document.documentElement.clientWidth, viewport.right) - EDGE;
    const top = Math.max(0, viewport.top) + EDGE;
    const bottom = Math.min(document.documentElement.clientHeight, viewport.bottom) - EDGE;
    panel.style.maxWidth = `${Math.max(0, right - left)}px`;
    panel.style.maxHeight = `${Math.max(0, bottom - top)}px`;
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    const below = badge.top + BADGE_GAP;
    const above = badge.top - BADGE_GAP - height;
    const y = below + height > bottom && above >= top ? above : below;
    panel.style.left = `${Math.max(left, Math.min(right - width, badge.left - width / 2))}px`;
    panel.style.top = `${Math.max(top, Math.min(bottom - height, y))}px`;
}

export function CanvasAgentInlineSteer({
    item, identity, anchor, canvas, layer, landed, open, onOpen, onClose, onSubmit, children,
}: Props) {
    const formId = useId();
    const triggerRef = useRef<HTMLButtonElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const mounted = useRef(false);
    const inFlight = useRef(false);
    const attempt = useRef<{ instruction: string; requestId: string }>(null);
    const [draft, setDraft] = useState("");
    const [pending, setPending] = useState(false);
    const [error, setError] = useState("");
    const instruction = draft.trim();

    useLayoutEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);

    useLayoutEffect(() => {
        const panel = panelRef.current;
        if (!open || !panel) return;
        const update = () => positionEditor(panel, anchor, canvas);
        const motionObserver = new MutationObserver(update);
        motionObserver.observe(anchor, { attributes: true, attributeFilter: ["style"] });
        const resizeObserver = new ResizeObserver(update);
        resizeObserver.observe(panel);
        resizeObserver.observe(canvas);
        window.addEventListener("resize", update);
        window.addEventListener("scroll", update, true);
        update();
        inputRef.current?.focus({ preventScroll: true });
        return () => {
            motionObserver.disconnect();
            resizeObserver.disconnect();
            window.removeEventListener("resize", update);
            window.removeEventListener("scroll", update, true);
            if (panel.contains(document.activeElement)) {
                canvas.closest<HTMLElement>("#canvas-main")?.focus({ preventScroll: true });
            }
        };
    }, [anchor, canvas, open]);

    function dismiss() {
        if (panelRef.current?.contains(document.activeElement)) {
            (triggerRef.current ?? canvas.closest<HTMLElement>("#canvas-main"))?.focus({ preventScroll: true });
        }
        onClose(identity);
    }

    function cancel() {
        if (!inFlight.current) setDraft("");
        setError("");
        dismiss();
    }

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        event.stopPropagation();
        if (!instruction || inFlight.current) return;

        const requestId = attempt.current?.instruction === instruction ? attempt.current.requestId : nanoid();
        attempt.current = { instruction, requestId };
        inFlight.current = true;
        setPending(true);
        setError("");
        inputRef.current?.focus({ preventScroll: true });
        try {
            await onSubmit(item, instruction, requestId);
            if (!mounted.current) return;
            attempt.current = null;
            setDraft("");
            dismiss();
        } catch (caught) {
            if (mounted.current) {
                setError(caught instanceof Error && caught.message.trim() ? caught.message : "发送失败，请重试。");
            }
        } finally {
            inFlight.current = false;
            if (mounted.current) setPending(false);
        }
    }

    const label = item.title ? `插话给「${item.title}」` : "插话给当前任务";
    return <>
        {landed ? <button
            type="button"
            ref={triggerRef}
            className="canvas-node-toolbar canvas-agent-steer-trigger"
            data-agent-steer-trigger
            data-canvas-no-zoom
            aria-label={label}
            aria-expanded={open}
            aria-controls={open ? formId : undefined}
            title={label}
            {...isolatedInteraction}
            onKeyDown={stop}
            onClick={event => {
                event.stopPropagation();
                if (open) cancel();
                else onOpen(identity);
            }}
        >{children}</button> : children}
        {open && createPortal(<div
            id={formId}
            ref={panelRef}
            className="canvas-agent-steer"
            role="dialog"
            data-canvas-keyboard-scope
            data-canvas-no-zoom
            aria-label={label}
            {...isolatedInteraction}
            onClick={stop}
            onCopy={stop}
            onCut={stop}
            onPaste={stop}
            onKeyDown={event => {
                event.stopPropagation();
                if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    cancel();
                }
            }}
        >
            <form data-agent-steer-form aria-busy={pending} onSubmit={submit}>
                {/* The canvas's capture-phase shortcuts recognize node toolbar controls. */}
                <div className="canvas-node-toolbar canvas-agent-steer-controls">
                    <input
                        ref={inputRef}
                        data-agent-steer-input
                        type="text"
                        aria-label="给当前任务的指令"
                        aria-describedby={error ? `${formId}-error` : undefined}
                        placeholder="输入调整指令"
                        value={draft}
                        readOnly={pending}
                        onChange={event => {
                            setDraft(event.target.value);
                            setError("");
                        }}
                    />
                    <button type="submit" aria-label="发送指令" disabled={!instruction || pending}>
                        {pending ? "发送中…" : "发送"}
                    </button>
                    <button type="button" aria-label="取消插话" title="取消插话" onClick={cancel}>
                        <X size={14} aria-hidden="true" />
                    </button>
                </div>
                {error && <div id={`${formId}-error`} className="canvas-agent-steer-error" role="alert">{error}</div>}
            </form>
        </div>, layer)}
    </>;
}
