import { imageAspectWarning } from "@/lib/canvas/canvas-result-settings";
import { SaveSkillImage } from "./save-skill-image";
import { Input } from "antd";
import { ArrowUpRight, AtSign, FileText, Film, Image, Music2, Search } from "lucide-react";
import { useState, useEffect, useMemo } from "react";
import { CachedResourceImage } from "@/components/cached-resource-image";
import { CanvasImagePreview } from "@/components/canvas/canvas-image-preview";
import { AppModal } from "@/components/ui/product/app-modal";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import type { AssistantTurn } from "@/services/api/agent-assistant";
import { resolveMediaUrl } from "@/services/file-storage";
import type { CanvasNodeData } from "@/types/canvas";
import { nativeOutput, type NativeTurnDrafts } from "./chat-native-drafts";
import { assistantProposalProgress } from "../canvas/canvas-assistant-copy";

export function ChatReferencePicker({ references, onPick, onClose }: {
    references: CanvasResourceReference[];
    onPick: (id: string) => void;
    onClose: () => void;
}) {
    const [search, setSearch] = useState("");
    const options = references.filter(item => item.title.toLowerCase().includes(search.trim().toLowerCase()));
    return <AppModal open title="从画布添加" footer={null} onCancel={onClose}>
        <Input prefix={<Search size={15}/>} autoFocus allowClear placeholder="搜索节点" value={search} onChange={event => setSearch(event.target.value)}/>
        <div className="chat-reference-menu">
            {!options.length && <p className="canvas-assistant-meta">{search ? "没有匹配的节点" : "这张画布还没有节点"}</p>}
            {options.map(item => {
                const Icon = item.kind === "image" ? Image : item.kind === "video" ? Film : item.kind === "audio" ? Music2 : FileText;
                return <button key={item.nodeId} type="button" onClick={() => { onPick(item.nodeId); onClose(); }}>
                    {item.kind === "image" && (item.previewUrl || item.storageKey)
                        ? <CachedResourceImage src={item.previewUrl} storageKey={item.storageKey} previewSize={256} alt="" fallback={<Icon size={18}/>}/>
                        : <Icon size={18}/>}
                    <span>{item.title}</span>
                </button>;
            })}
        </div>
    </AppModal>;
}

function ChatResultImage({ node }: { node: CanvasNodeData }) {
    const [loadedUrl, setLoadedUrl] = useState("");
    const [open, setOpen] = useState(false);
    const title = node.title || "生成的图片";
    return <>
        <button type="button" className="chat-result-image" aria-label={`放大查看 ${title}`} aria-haspopup="dialog"
            disabled={!loadedUrl} onClick={() => setOpen(true)}>
            <CachedResourceImage storageKey={node.metadata?.storageKey} src={node.metadata?.content} alt={title}
                onLoad={event => setLoadedUrl(event.currentTarget.currentSrc)} onLoadError={() => setLoadedUrl("")}
                fallback={<span>图片预览暂不可用</span>} loadingFallback={<span>正在读取图片…</span>}/>
        </button>
        {open && <CanvasImagePreview readOnly node={node} src={loadedUrl} alt={title} onClose={() => setOpen(false)}/>}
    </>;
}

function Playback({ node }: { node: CanvasNodeData }) {
    const [src, setSrc] = useState<string>();
    const { content, storageKey } = node.metadata ?? {};
    useEffect(() => {
        let mounted = true;
        setSrc(undefined);
        void resolveMediaUrl(storageKey, content, { renderable: true })
            .then(url => { if (mounted) setSrc(url); })
            .catch(() => { if (mounted) setSrc(""); });
        return () => { mounted = false; };
    }, [content, storageKey]);
    if (!src) return <span className="canvas-assistant-meta">{src === undefined ? "正在读取素材…" : "无法播放，请在画布查看"}</span>;
    return node.type === "video"
        ? <video src={src} controls playsInline preload="metadata" aria-label={node.title}/>
        : <audio src={src} controls preload="none" aria-label={node.title}/>;
}

export function ChatMediaResults({ drafts, turn, nodes, onPick, onLocate }: {
    drafts: NativeTurnDrafts;
    turn: AssistantTurn;
    nodes: CanvasNodeData[];
    onPick?: (id: string) => void;
    onLocate: (ids: string[]) => void;
}) {
    const media = useMemo(() => {
        const outputs = new Set(turn.deliveredNodes?.map(item => item.nodeId));
        for (const draft of drafts) if (nativeOutput(draft)) outputs.add(draft.node.id);
        for (const proposal of turn.proposals ?? []) {
            for (const id of assistantProposalProgress(proposal, nodes).nodeIds) outputs.add(id);
        }
        return nodes.filter(node => outputs.has(node.id) && ["image", "video", "audio"].includes(node.type)
            && node.metadata?.status === "success" && (node.metadata.storageKey || node.metadata.content));
    }, [drafts, nodes, turn]);
    if (!media.length) return null;
    return <div className="chat-media" role="group" aria-label="本轮作品">
        {media.map(node => <figure key={node.id} className={node.type === "image" ? "chat-image-figure" : undefined}>
            {node.type === "image" ? <ChatResultImage node={node}/> : <Playback node={node}/>}
            <figcaption>
                <button type="button" title="在画布上查看" onClick={() => onLocate([node.id])}><span>{node.title || "查看作品"}</span><ArrowUpRight size={14}/></button>
                {node.type === "image" && <SaveSkillImage turn={turn} node={node}/>}
                {onPick && <button type="button" onClick={() => onPick(node.id)}><AtSign size={13}/>引用</button>}
            </figcaption>
            {imageAspectWarning(node) && <span className="canvas-assistant-meta" role="status">{imageAspectWarning(node)}</span>}
        </figure>)}
    </div>;
}
