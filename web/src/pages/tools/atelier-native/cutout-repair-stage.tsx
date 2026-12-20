import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { ArtworkSource } from "./artwork-layers";
import { dragBox, type Box, type Grip, type Point, type Target } from "./cutout-repair-targets";
import { useBlobPreview } from "./layered-tool-common";

type Drag = { pointer: number; start: Point; grip: Grip; id?: string; box: Box };
type Props = {
    source: ArtworkSource;
    targets: Target[];
    selected: string;
    disabled: boolean;
    onSelect: (id: string) => void;
    onAdd: (box: Box) => void;
    onAdjust: (id: string, box: Box) => void;
};

function coordinates(event: PointerEvent<HTMLDivElement>): Point {
    const area = event.currentTarget.getBoundingClientRect();
    const norm = (n: number) => Math.max(0, Math.min(1000, Math.round(1000 * n)));
    return [norm((event.clientX - area.left) / area.width), norm((event.clientY - area.top) / area.height)];
}

function placement([l, t, r, b]: Box) {
    return { left: l / 10 + "%", top: t / 10 + "%", width: (r - l) / 10 + "%", height: (b - t) / 10 + "%" };
}

export function CutoutStage({ source, targets, selected, disabled, onSelect, onAdd, onAdjust }: Props) {
    const src = useBlobPreview(source.file);
    const drag = useRef<Drag | undefined>(undefined);
    const [draft, setDraft] = useState<{ id?: string; box: Box }>();

    function begin(event: PointerEvent<HTMLDivElement>) {
        if (disabled || drag.current || event.button !== 0 || !event.isPrimary) return;
        const element = event.target as HTMLElement;
        const id = element.closest<HTMLElement>("[data-target-id]")?.dataset.targetId;
        const target = event.shiftKey ? undefined : targets.find(item => item.id === id);
        const start = coordinates(event);
        const grip = target ? (element.dataset.grip as Grip ?? "move") : "draw";
        drag.current = { pointer: event.pointerId, start, id: target?.id, grip, box: target?.box ?? [...start, ...start] };
        if (target) onSelect(target.id);
        event.currentTarget.setPointerCapture(event.pointerId);
    }

    function update(event: PointerEvent<HTMLDivElement>, finish = false) {
        const state = drag.current;
        if (!state || state.pointer !== event.pointerId) return;
        const box = dragBox(state.box, state.grip, state.start, coordinates(event));
        if (!finish) {
            setDraft({ id: state.id, box });
            return;
        }
        cancel();
        if (disabled) return;
        if (state.id) onAdjust(state.id, box);
        else if (box[2] - box[0] >= 3 && box[3] - box[1] >= 3) onAdd(box);
    }

    function cancel() {
        drag.current = undefined;
        setDraft(undefined);
    }

    function nudge(event: KeyboardEvent, target: Target) {
        const moves: Record<string, Point> = { ArrowLeft: [-3, 0], ArrowUp: [0, -3], ArrowRight: [3, 0], ArrowDown: [0, 3] };
        const delta = moves[event.key];
        if (!delta) return;
        event.preventDefault();
        onSelect(target.id);
        onAdjust(target.id, dragBox(target.box, event.shiftKey ? "se" : "move", [0, 0], delta));
    }

    return <div className="atelier-native-preview cutout-preview">
        <div className="cutout-surface" role="group" aria-label="框选区域" aria-disabled={disabled}
            style={{ aspectRatio: source.width / source.height, width: `min(100%, ${58 * source.width / source.height}vh)` }}
            onPointerDown={begin} onPointerMove={event => update(event)} onPointerUp={event => update(event, true)}
            onLostPointerCapture={cancel} onPointerCancel={cancel}>
            {src && <img src={src} draggable={false} alt="原图预览" />}
            {targets.map((target, index) => <button key={target.id} type="button" disabled={disabled}
                data-target-id={target.id} aria-label={`调整目标框 ${index + 1} ${target.name}`} aria-pressed={selected === target.id}
                className="cutout-box" style={placement(target.id === draft?.id ? draft.box : target.box)}
                onKeyDown={event => nudge(event, target)} onClick={() => onSelect(target.id)}>
                <span className="cutout-number">{index + 1}</span>
                {selected === target.id && ["nw", "ne", "sw", "se"].map(grip =>
                    <span aria-hidden className="cutout-grip" key={grip} data-grip={grip} />)}
            </button>)}
            {draft && !draft.id && <div className="cutout-box" style={placement(draft.box)} />}
        </div>
    </div>;
}
