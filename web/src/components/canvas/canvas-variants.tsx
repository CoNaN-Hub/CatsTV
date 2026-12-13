import { useState } from "react";
import { CachedResourceImage } from "@/components/cached-resource-image";
import { activeImageHistoryIndex, currentImageBatch } from "@/lib/canvas/canvas-image-history";
import type { CanvasImageHistoryItem, CanvasNodeData } from "@/types/canvas";
import "./canvas-variants.css";

export function CanvasVariants({ node, items, onSelect, childrenNodes, onPrimary, editing }: {
    node: CanvasNodeData;
    items: CanvasImageHistoryItem[];
    onSelect?: (offset: number) => void;
    childrenNodes?: CanvasNodeData[];
    onPrimary?: (child: CanvasNodeData) => void;
    editing: boolean;
}) {
    const [opened, setOpened] = useState<string>();
    const index = activeImageHistoryIndex(node, items);
    const batch = currentImageBatch(items, index);
    const variants = childrenNodes ? childrenNodes.map(child => ({
        id: child.id, media: child.metadata, active: child.id === node.metadata?.primaryImageId,
        select: onPrimary && (() => onPrimary(child)),
    })) : batch.map(item => ({
        id: item.id, media: item, active: item === items[index],
        select: onSelect && (() => onSelect(items.indexOf(item) - index)),
    }));
    if (variants.length < 2) return null;
    const group = childrenNodes ? node.id : batch[0].batchRunId || batch[0].taskId;
    const expanded = editing || opened === group;
    return <div className="canvas-variants" data-canvas-no-zoom data-canvas-no-drag
        onMouseDown={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}
        onDoubleClick={e => e.stopPropagation()} onClick={e => e.stopPropagation()}
        onKeyDown={e => { if (e.key === "Escape" && !editing) { e.stopPropagation(); setOpened(undefined); } }}>
        {!editing && <button type="button" className="canvas-variant-count" aria-expanded={expanded}
            aria-label={expanded ? "收起变体" : `查看 ${variants.length} 个变体`}
            onClick={() => setOpened(expanded ? undefined : group)}>
            <svg viewBox="0 0 20 18" width="18" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden>
                <path d="M2 5v8M5 3v12"/><rect x="8" y="1.5" width="10.5" height="15" rx="2"/>
            </svg>
            {variants.length}
        </button>}
        {expanded && <div className="canvas-variant-strip" role="group" aria-label="本次生成的变体">
            {variants.map(({id,media,active,select}, i) => <button type="button" key={id} aria-pressed={active}
                disabled={!select || active || !(media?.storageKey || media?.content)} aria-label={`选择变体 ${i+1}`}
                onClick={select}>
                <CachedResourceImage storageKey={media?.storageKey} src={media?.content} previewSize={128}
                    draggable={false} className="size-full rounded-[inherit] object-cover" alt={`变体 ${i+1}`} />
            </button>)}
        </div>}
    </div>;
}
