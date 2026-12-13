import { Popover } from "antd";
import { Clapperboard, FileText, Image, Music2, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { referencePreviewUrl } from "@/components/canvas/canvas-mention-editable-dom";
import { useResolvedCanvasResourceReferences } from "@/components/canvas/use-resolved-canvas-resource-references";
import { canvasResourceDisplayName, type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import type { AssistantAttachment } from "@/services/api/agent-assistant";
import { resourceStorageKey } from "@/services/api/resources";
import { attachmentRangeError } from "@/services/assistant-attachments";
import { CanvasNodeType } from "@/types/canvas";
import { CanvasAssistantAttachments } from "./canvas-assistant-attachments";
import "./assistant-reference-strip.css";

type Props = {
    attachments: AssistantAttachment[];
    references: CanvasResourceReference[];
    onChange?: (index: number, value: AssistantAttachment) => void;
    onRemove?: (index: number) => void;
    onRemoveReference?: (nodeId: string) => void;
    onLocate?: (nodeIds: string[]) => void;
};

function attachmentReference(item: AssistantAttachment, index: number): CanvasResourceReference {
    const storageKey = resourceStorageKey(item.resourceId);
    return {
        id: `attachment:${item.assetId || item.nodeId || item.resourceId}:${index}`,
        nodeId: item.nodeId ?? "", title: item.name, label: item.name, kind: item.kind, active: true,
        storageKey: item.kind === "image" ? storageKey : undefined,
        videoPreviewSource: item.kind === "video" ? { metadata: { storageKey } } : undefined,
    };
}

export function AssistantReferenceGlyph({ reference, iconOnly = false }: { reference: CanvasResourceReference; iconOnly?: boolean }) {
    const [failed, setFailed] = useState("");
    const { kind, sourceType } = reference;
    const Icon = kind === "image" || kind === "character" || sourceType === CanvasNodeType.Image ? Image
        : kind === "video" || sourceType === CanvasNodeType.Video ? Clapperboard
        : kind === "audio" || sourceType === CanvasNodeType.Audio ? Music2 : FileText;
    const src = !iconOnly && (kind === "video" || kind === "image" || kind === "character") ? referencePreviewUrl(reference) : "";
    if (!src || failed === src) return <Icon size={18} aria-hidden="true" />;
    if (kind === "video" && !reference.previewUrl) {
        return <video src={src} aria-hidden="true" muted playsInline preload="metadata" onError={() => setFailed(src)} />;
    }
    return <img src={src} alt="" draggable={false} onError={() => setFailed(src)} />;
}

function Remove({ name, onClick }: { name: string; onClick: () => void }) {
    return <button type="button" className="assistant-reference-remove" title={name} aria-label={name} onClick={onClick}>
        <X size={12} aria-hidden="true" />
    </button>;
}

function AttachmentSettings({ attachment, reference, onChange }: {
    attachment: AssistantAttachment;
    reference: CanvasResourceReference;
    onChange?: (value: AssistantAttachment) => void;
}) {
    const [open, setOpen] = useState(false);
    const trigger = useRef<HTMLButtonElement>(null);
    const panel = useRef<HTMLDivElement>(null);
    const error = attachmentRangeError(attachment);
    const label = `${onChange ? "附件设置" : "预览附件"} ${attachment.name}`;
    return <Popover placement="topLeft" trigger="click" arrow={false} destroyOnHidden fresh
        open={open} onOpenChange={setOpen} afterOpenChange={visible => { if (visible) panel.current?.focus({ preventScroll: true }); }}
        content={<div role="dialog" aria-label={label} ref={panel} tabIndex={-1} className="assistant-reference-settings"
            data-canvas-keyboard-scope data-canvas-no-zoom data-canvas-wheel-scroll
            onPointerDown={event => event.stopPropagation()} onKeyDown={event => {
                event.stopPropagation();
                if (event.key === "Escape" && !event.defaultPrevented) {
                    setOpen(false);
                    trigger.current?.focus({ preventScroll: true });
                }
            }}>
            <CanvasAssistantAttachments attachments={[attachment]} onChange={onChange ? (_, value) => onChange(value) : undefined} />
        </div>}>
        <button type="button" ref={trigger} className="assistant-reference-thumb" title={error || attachment.name}
            aria-label={label} aria-haspopup="dialog" aria-expanded={open} aria-invalid={!!error} aria-description={error ?? undefined}>
            <AssistantReferenceGlyph reference={reference} />
        </button>
    </Popover>;
}

const noCanvasReferences: CanvasResourceReference[] = [];

export function SentReferences({ attachments }: { attachments?: AssistantAttachment[] }) {
    if (!attachments?.length) return null;
    return <AssistantReferenceStrip attachments={attachments} references={noCanvasReferences} />;
}

export function AssistantReferenceStrip({ attachments, references, onChange, onRemove, onRemoveReference, onLocate }: Props) {
    const all = useMemo(() => [...attachments.map(attachmentReference), ...references], [attachments, references]);
    const resolved = useResolvedCanvasResourceReferences(all, { videoPreviewEnabled: true });
    if (!resolved.length) return null;
    return <div className="assistant-reference-strip" role="group" aria-label="参考素材" data-canvas-wheel-scroll>
        {resolved.map((item, index) => {
            const attachment = attachments[index];
            const name = canvasResourceDisplayName(item);
            if (attachment) return <div key={item.id} className="assistant-reference-item">
                <AttachmentSettings reference={item} attachment={attachment} onChange={onChange && (value => onChange(index, value))} />
                {onRemove && <Remove name={`移除 ${name}`} onClick={() => onRemove(index)} />}
            </div>;
            return <div key={item.id} className="assistant-reference-item" data-reference-node-id={item.nodeId}>
                {onLocate ? <button type="button" className="assistant-reference-thumb" title={name}
                    aria-label={`在画布上定位 ${name}`} onClick={() => onLocate([item.nodeId])}>
                    <AssistantReferenceGlyph reference={item} />
                </button> : <span className="assistant-reference-thumb" role="img" aria-label={name} title={name}>
                    <AssistantReferenceGlyph reference={item} />
                </span>}
                {onRemoveReference && <Remove name={`移除引用 ${name}`} onClick={() => onRemoveReference(item.nodeId)} />}
            </div>;
        })}
    </div>;
}
