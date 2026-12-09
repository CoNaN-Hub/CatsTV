import { AudioLines, FileText, Image, Pencil, Sparkles, Video } from "lucide-react";
import type { ReactNode } from "react";
import { canShowCanvasMediaStarter } from "@/lib/canvas/canvas-node-semantics";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { useCanvasNodeActions } from "./canvas-node-action-context";
import "./canvas-node-media-starter.css";

const starterByType = {
    [CanvasNodeType.Text]: { icon: FileText, label: "写正文" },
    [CanvasNodeType.Image]: { icon: Image, label: "写图片提示词" },
    [CanvasNodeType.Video]: { icon: Video, label: "写视频提示词" },
    [CanvasNodeType.Audio]: { icon: AudioLines, label: "写音频提示词" },
};

export function CanvasNodeStarter({ node, readOnly, media, children, onOpen }: {
    node: CanvasNodeData; readOnly?: boolean; media?: boolean; children?: ReactNode; onOpen?: () => void;
}) {
    const { askAboutNode, editGenerationInput } = useCanvasNodeActions();
    const starter = starterByType[node.type as keyof typeof starterByType];
    if (!readOnly && starter && onOpen) return (
        <div className="canvas-node-quiet-starter" data-canvas-node-starter={node.type}>
            <starter.icon size={28} strokeWidth={1.5} aria-hidden="true" />
            <div className="canvas-node-starter-actions" data-canvas-no-drag
                onPointerDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()}>
                <button type="button" data-canvas-node-starter-action="edit"
                    onClick={(event) => { event.stopPropagation(); onOpen(); }}>
                    <Pencil size={13} aria-hidden="true" />{starter.label}
                </button>
                {askAboutNode ? (
                    <button type="button" data-canvas-node-starter-action="agent" aria-label="交给 Agent" title="交给 Agent"
                        onClick={(event) => { event.stopPropagation(); askAboutNode(node); }}>
                        <Sparkles size={15} aria-hidden="true" />
                    </button>
                ) : null}
            </div>
        </div>
    );
    if (readOnly || (media && !canShowCanvasMediaStarter(node))) return children;
    const writePrompt = media && editGenerationInput;
    if (!askAboutNode && !writePrompt) return children;
    return <div className="canvas-node-media-starter" data-canvas-no-zoom data-text-starter={!media || undefined}>
        {children}
        {askAboutNode ? <button type="button" onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
            onClick={event => { event.stopPropagation(); askAboutNode(node); }}>
            <Sparkles size={15} aria-hidden="true" />交给 Agent
        </button> : null}
        {writePrompt ? <button type="button" onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
            onClick={event => { event.stopPropagation(); writePrompt(node); }}>
            <Pencil size={14} aria-hidden="true" />写提示词
        </button> : null}
    </div>;
}
