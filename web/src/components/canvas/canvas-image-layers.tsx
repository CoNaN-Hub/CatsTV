import { useContext, useState } from "react";
import { ChevronUp, ChevronDown, Eye, EyeOff, Trash2 } from "lucide-react";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { resolveImageUrl } from "@/services/image-storage";
import { CanvasNodeGraphContext } from "./canvas-node-graph-context";
import { SequenceThumb } from "./nodes/sequence-assets";

export type OverlayLayer = {
    source: CanvasNodeData;
    image: HTMLImageElement;
    x: number;
    y: number;
    scale: number;
    opacity: number;
    hidden: boolean;
    blend: GlobalCompositeOperation;
};

export function renderLayers(ctx: CanvasRenderingContext2D, layers: OverlayLayer[]) {
    const { width, height } = ctx.canvas;
    for (const layer of layers) {
        if (layer.hidden || !layer.opacity) continue;
        ctx.save();
        ctx.globalCompositeOperation = layer.blend;
        ctx.globalAlpha = layer.opacity / 100;
        const ratio = (Math.min(width / layer.image.naturalWidth, height / layer.image.naturalHeight) * layer.scale) / 100;
        const w = layer.image.naturalWidth * ratio,
            h = layer.image.naturalHeight * ratio;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.filter = "none";
        ctx.drawImage(layer.image, layer.x * width - w / 2, layer.y * height - h / 2, w, h);
        ctx.restore();
    }
}

export async function readLayer(node: CanvasNodeData) {
    const src = await resolveImageUrl(node.metadata?.storageKey, node.metadata?.content, { cacheMiss: true, renderable: true });
    if (!src) throw Error("素材不可用");
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.src = src;
    await image.decode();
    return image;
}

export function LayerControls({ node, layers, selected, select, update }: { node: CanvasNodeData; layers: OverlayLayer[]; selected: number; select: (index: number) => void; update: (layers: OverlayLayer[]) => void }) {
    const graph = useContext(CanvasNodeGraphContext);
    const [pending, setPending] = useState(false);
    const [error, fail] = useState("");
    const layer = layers[selected];
    const candidates = (graph.clipSources || graph.canvas?.nodes || []).filter((n) => n.id !== node.id && n.type === CanvasNodeType.Image && (n.metadata?.storageKey || n.metadata?.content));
    const change = (i: number, patch: Partial<OverlayLayer>) => update(layers.map((l, j) => (i === j ? { ...l, ...patch } : l)));
    const move = (to: number) => {
        const next = layers.slice();
        next.splice(to, 0, ...next.splice(selected, 1));
        select(to);
        update(next);
    };
    async function add(source: CanvasNodeData) {
        setPending(true);
        fail("");
        try {
            const image = await readLayer(source);
            select(layers.length);
            update([...layers, { source, image, x: 0.5, y: 0.5, scale: 60, opacity: 100, hidden: false, blend: "source-over" }]);
        } catch {
            fail("无法读取图层，请检查素材是否可用");
        } finally {
            setPending(false);
        }
    }
    return (
        <fieldset disabled={pending} className="mw-layer-controls">
            <small>从画布添加图片，拖动画面可移动选中的图层。添加到画布时将合成为一张新图。</small>
            <div className="mw-thumbs">
                {candidates.map((source) => (
                    <button key={source.id} aria-label={"添加图层 " + source.title} title={source.title} onClick={() => add(source)}>
                        <SequenceThumb source={source} />
                    </button>
                ))}
            </div>
            {!candidates.length && <small>画布中没有其他图片</small>}
            {pending && <small>正在读取图片…</small>}
            {error && <p role="alert">{error}</p>}
            {layers
                .map((entry, i) => (
                    <div key={i}>
                        <button aria-pressed={i === selected} onClick={() => select(i)}>
                            <span className="truncate">
                                {i + 1} · {entry.source.title}
                            </span>
                        </button>
                        <button aria-label={(entry.hidden ? "显示" : "隐藏") + "图层 " + (i + 1)} onClick={() => change(i, { hidden: !entry.hidden })}>
                            {entry.hidden ? <EyeOff /> : <Eye />}
                        </button>
                        <button
                            aria-label={"移除图层 " + (i + 1)}
                            onClick={() => {
                                update(layers.filter((_, j) => j !== i));
                                select(Math.max(0, selected - (i <= selected ? 1 : 0)));
                            }}
                        >
                            <Trash2 />
                        </button>
                    </div>
                ))
                .reverse()}
            <small>底图 · {node.title}</small>
            {layer && (
                <>
                    <div>
                        <button disabled={selected === layers.length - 1} onClick={() => move(selected + 1)}>
                            <ChevronUp />
                            上移
                        </button>
                        <button disabled={!selected} onClick={() => move(selected - 1)}>
                            <ChevronDown />
                            下移
                        </button>
                        <button onClick={() => change(selected, { x: 0.5, y: 0.5 })}>居中</button>
                    </div>
                    <select aria-label="混合模式" value={layer.blend} onChange={(e) => change(selected, { blend: e.target.value as GlobalCompositeOperation })}>
                        <option value="source-over">正常</option>
                        <option value="multiply">正片叠底</option>
                        <option value="screen">滤色</option>
                        <option value="overlay">叠加</option>
                        <option value="soft-light">柔光</option>
                    </select>
                    <label>
                        不透明度<output>{layer.opacity}%</output>
                        <input aria-label="图层不透明度" type="range" value={layer.opacity} onChange={(e) => change(selected, { opacity: +e.target.value })} />
                    </label>
                    <label>
                        缩放<output>{layer.scale}%</output>
                        <input aria-label="图层缩放" type="range" min="5" max="300" value={layer.scale} onChange={(e) => change(selected, { scale: +e.target.value })} />
                    </label>
                </>
            )}
        </fieldset>
    );
}
