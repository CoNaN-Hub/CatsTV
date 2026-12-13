import { ArrowUpRight, Pencil, Sparkles } from "lucide-react";
import type { ReactNode } from "react";
import { canShowCanvasMediaStarter } from "@/lib/canvas/canvas-node-semantics";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { AgentAvatar } from "./canvas-agent-avatar";
import { useCanvasNodeActions } from "./canvas-node-action-context";
import "./canvas-node-media-starter.css";

const starterByType = {
    [CanvasNodeType.Text]: { role: "writer", label: "写正文", hint: "双击写正文" },
    [CanvasNodeType.Image]: { role: "visual", label: "写图片提示词", hint: "双击写提示词" },
    [CanvasNodeType.Video]: { role: "director", label: "写视频提示词", hint: "双击写提示词" },
    [CanvasNodeType.Audio]: { role: "sound", label: "写音频提示词", hint: "双击写提示词" },
} as const;

export function CanvasNodeStarter({ node, selected, readOnly, media, children, onOpen }: {
    node: CanvasNodeData; selected?: boolean; readOnly?: boolean; media?: boolean; children?: ReactNode; onOpen?: () => void;
}) {
    const { askAboutNode, editGenerationInput, nodeDictationAvailable } = useCanvasNodeActions();
    const voiceAvailable = Boolean(askAboutNode && nodeDictationAvailable);
    const starter = starterByType[node.type as keyof typeof starterByType];
    if (!readOnly && starter && onOpen) return (
        <div className="canvas-node-quiet-starter" data-canvas-node-starter={node.type}
            data-canvas-node-voice-target={voiceAvailable ? node.id : undefined}>
            <div className="canvas-node-starter-center">
                <AgentAvatar role={starter.role} state="idle" />
                {askAboutNode ? (
                    <button type="button" data-canvas-node-starter-action="agent" data-canvas-no-drag aria-label="交给 Agent"
                        aria-description={voiceAvailable ? "指向或选中节点后，按住空格听写" : undefined}
                        onPointerDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()}
                        onClick={(event) => { event.stopPropagation(); askAboutNode(node); }}>
                        {voiceAvailable ? <>按住 <kbd>空格</kbd> 和 Agent 说</> : <>交给 Agent<ArrowUpRight size={13} aria-hidden="true" /></>}
                    </button>
                ) : null}
                <button type="button" data-canvas-node-starter-action="edit" data-canvas-no-drag aria-label={starter.label}
                    onPointerDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()}
                    onClick={(event) => { event.stopPropagation(); onOpen(); }}>
                    {askAboutNode ? "或" : ""}{selected ? starter.hint.replace("双击", "单击") : starter.hint}
                </button>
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
