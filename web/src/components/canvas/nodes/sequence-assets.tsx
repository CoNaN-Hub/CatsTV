import { useContext, useState } from "react";
import { createPortal } from "react-dom";
import { AudioLines, Clapperboard, FileText, Check, Star, X } from "lucide-react";
import { CachedResourceImage } from "@/components/cached-resource-image";
import { useResourceVideoPlayback } from "@/hooks/use-resource-video-playback";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { CanvasNodeGraphContext } from "../canvas-node-graph-context";

export function SequenceThumb({ source }: { source: CanvasNodeData }) {
    const key = source.metadata?.storageKey || "";
    const src = source.metadata?.content || "";
    const playback = useResourceVideoPlayback(key, src, source.type === CanvasNodeType.Video);
    if (source.type === CanvasNodeType.Video) return <video muted playsInline preload="metadata" src={playback.url || undefined} />;
    if (source.type === CanvasNodeType.Audio) return <AudioLines />;
    if (source.type === CanvasNodeType.Sequence) return <Clapperboard />;
    if (source.type !== CanvasNodeType.Image) return <FileText />;
    return <CachedResourceImage storageKey={key} src={src} alt={source.title} previewSize={256} />;
}

export function SequenceAssets({ node, sources, close }: { node: CanvasNodeData; sources: CanvasNodeData[]; close: () => void }) {
    const graph = useContext(CanvasNodeGraphContext);
    const [filter, setFilter] = useState("全部");
    const [search, setSearch] = useState("");
    const [ids, select] = useState<string[]>([]);
    const choices = (graph.clipSources || []).filter(
        (s) =>
            !sources.some((n) => n.id === s.id) &&
            s.title.toLowerCase().includes(search.trim().toLowerCase()) &&
            (filter === "全部" ||
                (filter === "收藏" && s.metadata?.canvasFavorite) ||
                filter === (s.type === CanvasNodeType.Audio ? "音频" : s.type === CanvasNodeType.Video ? "视频" : "图片")),
    );
    return createPortal(
        <div
            className="seq-modal"
            data-canvas-no-zoom
            role="dialog" aria-modal="true" data-canvas-keyboard-scope
            aria-label="从画布添加"
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
                e.stopPropagation();
                if (e.target === e.currentTarget) close();
            }}
            onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Escape") close();
            }}
            onWheel={(e) => e.stopPropagation()}
        >
            <section>
                <header>
                    <strong>从画布添加</strong>
                    <button aria-label="关闭" onClick={close}>
                        <X />
                    </button>
                </header>
                <nav>
                    {["全部", "图片", "视频", "音频", "收藏"].map((name) => (
                        <button key={name} aria-pressed={filter === name} onClick={() => setFilter(name)}>
                            {name}
                        </button>
                    ))}
                    <input autoFocus placeholder="搜索素材" value={search} onChange={(e) => setSearch(e.target.value)} />
                </nav>
                <div className="seq-assets">
                    {choices.map((s) => (
                        <button
                            key={s.id}
                            aria-label={s.title}
                            aria-pressed={ids.includes(s.id)}
                            onClick={() => select(ids.includes(s.id) ? ids.filter((i) => i !== s.id) : [...ids, s.id])}
                        >
                            <div>
                                <SequenceThumb source={s} />
                                {ids.includes(s.id) && (
                                    <span>
                                        <Check />
                                        {ids.indexOf(s.id) + 1}
                                    </span>
                                )}
                            </div>
                            {s.metadata?.canvasFavorite && <Star />}
                            {s.title}
                        </button>
                    ))}
                    {!choices.length && <p>没有可添加的素材</p>}
                </div>
                <footer>
                    <label>
                        本地上传
                        <input
                            hidden
                            type="file"
                            accept="image/*,audio/*,video/*"
                            multiple
                            onChange={async (e) => {
                                const files = Array.from(e.target.files || []);
                                if (files.length && (await graph.uploadClips?.(files, node))) close();
                            }}
                        />
                    </label>
                    <button
                        className="seq-primary"
                        disabled={!ids.length}
                        onClick={() => {
                            ids.forEach((i) => graph.setClip?.(node.id, i, true));
                            close();
                        }}
                    >
                        添加片段 {ids.length || ""}
                    </button>
                </footer>
            </section>
        </div>,
        document.body,
    );
}
