import { useEffect, useEffectEvent, useRef, type PointerEvent } from "react";

type StrokeEvent = PointerEvent<HTMLCanvasElement>;

export function useImageStroke(begin: (event: StrokeEvent) => void, move: (event: StrokeEvent) => void, finish: () => void) {
    const active = useRef<{ id: number; reportedButton: boolean } | null>(null);
    const stop = (event?: StrokeEvent) => {
        if (!active.current || (event && active.current.id !== event.pointerId)) return;
        active.current = null;
        finish();
    };
    const stopOnBlur = useEffectEvent(() => stop());
    useEffect(() => {
        const onBlur = () => stopOnBlur();
        window.addEventListener("blur", onBlur);
        return () => window.removeEventListener("blur", onBlur);
    }, []);
    return {
        onPointerDown(event: StrokeEvent) {
            if (event.button !== 0 || !event.isPrimary) return;
            event.preventDefault();
            event.stopPropagation();
            stop();
            event.currentTarget.setPointerCapture(event.pointerId);
            active.current = { id: event.pointerId, reportedButton: !!(event.buttons & 1) };
            begin(event);
        },
        onPointerMove(event: StrokeEvent) {
            const stroke = active.current;
            if (!stroke || stroke.id !== event.pointerId) return;
            // Native WebKit can report buttons=0 throughout a captured
            // primary drag. Only infer a missed release after seeing a press.
            if (event.buttons & 1) stroke.reportedButton = true;
            else if (stroke.reportedButton || !event.currentTarget.hasPointerCapture(stroke.id)) return stop(event);
            event.preventDefault();
            event.stopPropagation();
            move(event);
        },
        onPointerUp: stop,
        onPointerCancel: stop,
        onLostPointerCapture: stop,
    };
}
