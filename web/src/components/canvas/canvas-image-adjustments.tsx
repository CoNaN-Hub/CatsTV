import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { ArrowLeft, FlipHorizontal, Lock, LockOpen, RotateCcw, RotateCw } from "lucide-react";
import type { CanvasNodeData } from "@/types/canvas";
import { saveOwnedOrBrowserBlob } from "@/services/desktop-media-save";
import { LayerControls, readLayer, renderLayers, type OverlayLayer } from "./canvas-image-layers";
import { useEditSteps, MediaNumber } from "./media-editor-shell";

type Size = { w: number; h: number };
type Rect = Size & { x: number; y: number };
type Settings = Rect & { turns: number; flip: boolean; layers: OverlayLayer[] };
type Props = {
    mode: "裁剪" | "旋转" | "调整" | "添加图层";
    node: CanvasNodeData;
    back: () => void;
    save: (url: string, sources?: string[]) => Promise<void>;
    render: (preview: ReactNode, panel: ReactNode, ratio: number, busy: boolean, undo?: () => void, redo?: () => void, download?: () => void) => ReactNode;
};
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(n)));
export function ImageAdjustments(props: Props) {
    const [image, set] = useState<HTMLImageElement>();
    const [error, fail] = useState("");
    useEffect(() => {
        let live = true;
        readLayer(props.node)
            .then((img) => {
                if (live) set(img);
            })
            .catch((e) => {
                if (live) fail(e.message);
            });
        return () => {
            live = false;
        };
    }, [props.node.id]);
    if (!image)
        return props.render(
            null,
            <button className="mw-subhead" onClick={props.back}>
                <ArrowLeft />
                {error || "正在读取原图…"}
            </button>,
            props.node.width / props.node.height,
            false,
        );
    return <Adjust {...props} image={image} />;
}
function Adjust({ node, mode, back, save, render, image }: Props & { image: HTMLImageElement }) {
    const [locked, lock] = useState(false);
    const [busy, working] = useState(false);
    const [error, fail] = useState("");
    const W = image.naturalWidth,
        H = image.naturalHeight;
    const crop = mode === "裁剪";
    const original = { w: W, h: H, x: 0, y: 0, turns: 0, flip: false, layers: [] };
    const { value, change, undo, redo } = useEditSteps<Settings>(original);
    const [dragged, preview] = useState<Settings>();
    const drag = useRef<{ x: number; y: number; mode: string } | null>(null);
    const rect = dragged || value;
    const { w, h, x, y, turns, flip } = rect;
    const rotated = !!(turns % 2);
    const layering = mode === "添加图层";
    const sameSize = mode === "调整" && w === W && h === H;
    const [selected, select] = useState(0);
    const active = Math.max(0, Math.min(selected, rect.layers.length - 1));
    const canvas = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const c = canvas.current;
        if (!c) return;
        const k = Math.min(1, 2048 / Math.max(W, H));
        c.width = Math.max(1, Math.round(k * W));
        c.height = Math.max(1, Math.round(k * H));
        const ctx = c.getContext("2d")!;
        ctx.drawImage(image, 0, 0, c.width, c.height);
        renderLayers(ctx, rect.layers);
    }, [image, rect.layers, W, H]);
    function move(e: PointerEvent<HTMLDivElement>) {
        const start = drag.current;
        if (!start) return;
        const box = e.currentTarget.getBoundingClientRect();
        const u = clamp(((e.clientX - box.left) * W) / box.width, 0, W),
            v = clamp(((e.clientY - box.top) * H) / box.height, 0, H);
        const dx = u - start.x,
            dy = v - start.y;
        if (start.mode === "move") {
            preview({ ...value, x: clamp(value.x + dx, 0, W - value.w), y: clamp(value.y + dy, 0, H - value.h) });
            return;
        }
        const west = start.mode.includes("w"),
            north = start.mode.includes("n");
        const l = west ? clamp(value.x + dx, 0, value.x + value.w - 1) : value.x;
        const t = north ? clamp(value.y + dy, 0, value.y + value.h - 1) : value.y;
        preview({ ...value, x: l, y: t, w: west ? value.w + value.x - l : clamp(value.w + dx, 1, W - l), h: north ? value.h + value.y - t : clamp(value.h + dy, 1, H - t) });
    }
    function aspect(r: number) {
        const w = Math.round(Math.min(W, H * r)),
            h = Math.round(w / r);
        change({ ...value, w, h, x: Math.floor((W - w) / 2), y: Math.floor((H - h) / 2) });
    }
    function dimension(key: "w" | "h", n: number) {
        const size = clamp(n, 1, crop ? (key === "w" ? W - x : H - y) : 16384);
        change({ ...value, [key]: size, ...(!crop && locked ? (key === "w" ? { h: Math.max(1, Math.round((size * H) / W)) } : { w: Math.max(1, Math.round((size * W) / H)) }) : {}) });
    }
    async function output(file: boolean) {
        if (busy) return;
        fail("");
        working(true);
        try {
            if (w * h > 48000000 || Math.max(w, h) > 16384) throw Error("输出尺寸过大，请调小宽高");
            const c = document.createElement("canvas");
            c.width = rotated ? h : w;
            c.height = rotated ? w : h;
            const ctx = c.getContext("2d")!;
            ctx.imageSmoothingQuality = "high";
            ctx.translate(c.width / 2, c.height / 2);
            ctx.rotate((turns * Math.PI) / 2);
            ctx.scale(flip ? -1 : 1, 1);
            ctx.drawImage(image, x, y, crop ? w : W, crop ? h : H, -w / 2, -h / 2, w, h);
            if (layering) renderLayers(ctx, rect.layers);
            if (file) await saveOwnedOrBrowserBlob(node.title + "-" + mode + ".png", await new Promise<Blob>((resolve, reject) => c.toBlob((blob) => (blob ? resolve(blob) : reject(Error("无法保存图片"))))));
            else
                await save(
                    c.toDataURL("image/png"),
                    rect.layers.filter((l) => !l.hidden && l.opacity).map((l) => l.source.id),
                );
        } catch (e) {
            fail(e instanceof Error ? e.message : "保存失败");
        } finally {
            working(false);
        }
    }
    return render(
        <>
            {layering ? (
                <canvas
                    ref={canvas}
                    aria-label="移动选中图层"
                    onPointerDown={(e) => {
                        if (!rect.layers.length) return;
                        e.currentTarget.setPointerCapture(e.pointerId);
                        drag.current = { mode: "layer", x: e.clientX, y: e.clientY };
                    }}
                    onPointerMove={(e) => {
                        const start = drag.current;
                        if (!start) return;
                        const r = e.currentTarget.getBoundingClientRect();
                        preview({ ...value, layers: value.layers.map((l, i) => (i !== active ? l : { ...l, x: l.x + (e.clientX - start.x) / r.width, y: l.y + (e.clientY - start.y) / r.height })) });
                    }}
                    onPointerCancel={() => {
                        drag.current = null;
                        preview(undefined);
                    }}
                    onPointerUp={() => {
                        if (dragged) change(dragged);
                        drag.current = null;
                        preview(undefined);
                    }}
                />
            ) : (
                <img
                    draggable={false}
                    alt={node.title}
                    src={image.src}
                    style={{ width: rotated ? (100 * w) / h + "%" : "100%", height: rotated ? (100 * h) / w + "%" : "100%", transform: "rotate(" + 90 * turns + "deg) scaleX(" + (flip ? -1 : 1) + ")" }}
                />
            )}
            {crop && (
                <div
                    className="mw-crop"
                    onPointerDown={(e) => {
                        const r = e.currentTarget.getBoundingClientRect();
                        e.currentTarget.setPointerCapture(e.pointerId);
                        drag.current = { mode: (e.target as HTMLElement).dataset.corner || "move", x: Math.round(((e.clientX - r.left) * W) / r.width), y: Math.round(((e.clientY - r.top) * H) / r.height) };
                    }}
                    onPointerMove={move}
                    onPointerCancel={() => {
                        drag.current = null;
                        preview(undefined);
                    }}
                    onPointerUp={() => {
                        if (dragged) change(dragged);
                        drag.current = null;
                        preview(undefined);
                    }}
                >
                    <div style={{ left: (x / W) * 100 + "%", top: (y / H) * 100 + "%", width: (w / W) * 100 + "%", height: (h / H) * 100 + "%" }}>
                        {["nw", "ne", "sw", "se"].map((d) => (
                            <i key={d} data-corner={d} />
                        ))}
                    </div>
                </div>
            )}
        </>,
        <div className="mw-card mw-controls">
            <button className="mw-subhead" aria-label="返回更多编辑" disabled={busy} onClick={back}>
                <ArrowLeft />
                {mode === "调整" ? "调整像素" : mode}
                <small>基础图层</small>
            </button>
            {mode === "调整" && (
                <small>
                    原图尺寸　{W} × {H}
                </small>
            )}
            {layering ? (
                <LayerControls node={node} layers={rect.layers} selected={active} select={select} update={(layers) => change({ ...value, layers })} />
            ) : mode === "旋转" ? (
                <>
                    <button onClick={() => change({ ...value, turns: turns - 1 })}>
                        <RotateCcw />
                        向左旋转 90°
                    </button>
                    <button onClick={() => change({ ...value, turns: turns + 1 })}>
                        <RotateCw />
                        向右旋转 90°
                    </button>
                    <button onClick={() => change({ ...value, flip: !flip })}>
                        <FlipHorizontal />
                        水平翻转
                    </button>
                </>
            ) : (
                <>
                    {crop && (
                        <div className="mw-ratios">
                            {["原图", "1:1", "4:3", "3:4", "16:9", "9:16"].map((s, i) => (
                                <button key={s} onClick={() => aspect([W / H, 1, 4 / 3, 3 / 4, 16 / 9, 9 / 16][i])}>
                                    {s}
                                </button>
                            ))}
                        </div>
                    )}
                    <div className="mw-pair">
                        <label>
                            W<MediaNumber label="宽度" min={1} max={crop ? W - x : 16384} value={w} onChange={(n) => dimension("w", n)} />
                            px
                        </label>
                        {!crop && (
                            <button aria-label="锁定宽高比" aria-pressed={locked} onClick={() => lock(!locked)}>
                                {locked ? <Lock /> : <LockOpen />}
                            </button>
                        )}
                        <label>
                            H<MediaNumber label="高度" min={1} max={crop ? H - y : 16384} value={h} onChange={(n) => dimension("h", n)} />
                            px
                        </label>
                    </div>
                </>
            )}
            {sameSize && <small role="status">修改宽度或高度后即可添加。只想改变画幅可用「裁剪」。</small>}
            <button disabled={!undo || busy || sameSize} onClick={() => change(original)}>
                全部重置
            </button>
            {error && <p role="alert">{error}</p>}
            <button className="mw-primary" disabled={busy || !undo || sameSize || (layering && !rect.layers.some((l) => !l.hidden && l.opacity))} onClick={() => void output(false)}>
                {busy ? "正在保存…" : "添加到画布"}
            </button>
        </div>,
        crop ? W / H : rotated ? h / w : w / h,
        busy,
        undo,
        redo,
        () => void output(true),
    );
}
