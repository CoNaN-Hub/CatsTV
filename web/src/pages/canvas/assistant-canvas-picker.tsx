import { useEffect, useEffectEvent, useState } from "react";
import { createPortal } from "react-dom";
import { SquareMousePointer } from "lucide-react";

/** Pick without changing the canvas selection or opening the selected node's editor. */
export function AssistantCanvasPicker({ onPick, onClose }: {
    onPick: (id: string) => void;
    onClose: () => void;
}) {
    const [editor] = useState(() => document.querySelector<HTMLElement>("#canvas-main [data-canvas-editor]"));
    const pick = useEffectEvent(onPick);
    const close = useEffectEvent(onClose);
    useEffect(() => {
        if (!editor) { close(); return; }
        editor.dataset.referencePicking = "true";
        const handle = (event: Event) => {
            const node = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-node-id]") : null;
            if (!node?.dataset.nodeId || !editor.contains(node)) return;
            event.stopImmediatePropagation();
            event.preventDefault();
            if (event.type === "click") pick(node.dataset.nodeId);
        };
        const leave = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || event.isComposing) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            close();
        };
        const events = ["pointerdown", "mousedown", "dragstart", "dblclick", "click"];
        events.forEach(name => window.addEventListener(name, handle, true));
        window.addEventListener("keydown", leave, true);
        return () => {
            delete editor.dataset.referencePicking;
            events.forEach(name => window.removeEventListener(name, handle, true));
            window.removeEventListener("keydown", leave, true);
        };
    }, [editor]);
    if (!editor) return null;
    return createPortal(<div className="assistant-pick-banner" data-canvas-no-zoom data-canvas-keyboard-scope>
        <SquareMousePointer size={17} aria-hidden="true"/>
        <div role="status">从画布添加<small>点击节点以添加为引用</small></div>
        <button type="button" aria-label="退出从画布添加" onClick={onClose}>退出</button>
    </div>, editor);
}
