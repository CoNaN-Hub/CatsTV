import { Button, InputNumber, Slider } from "antd";
import { Download, Grid3X3, ImagePlus, RotateCcw } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";

import { sanitizeDownloadFileName } from "@/lib/canvas/canvas-media-download";
import type { AiToolControlsProps } from "./tools-ai-contract";
import "./tool-image-tile.css";

const minZoom = 0.25;
const maxZoom = 4;
const maxEdge = 8192;
const maxPixels = 4096 ** 2;
const initialView = { x: 0, y: 0, zoom: 1 };

type View = typeof initialView;
type PixelSize = { width: number; height: number };
type Texture = { key: string; name: string; image: HTMLImageElement; thumbnail: string };

function drawTiles(canvas: HTMLCanvasElement, texture: HTMLImageElement, size: PixelSize, view: View) {
    const context = canvas.getContext("2d");
    const pattern = context?.createPattern(texture, "repeat");
    if (!context || !pattern) throw new Error("当前浏览器无法预览图片平铺。");
    const sx = canvas.width / size.width;
    const sy = canvas.height / size.height;
    const tileWidth = view.zoom * texture.naturalWidth;
    const tileHeight = view.zoom * texture.naturalHeight;
    pattern.setTransform(new DOMMatrix([view.zoom * sx, 0, 0, view.zoom * sy, (view.x % tileWidth) * sx, (view.y % tileHeight) * sy]));
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = pattern;
    context.fillRect(0, 0, canvas.width, canvas.height);
}

function magnify(view: View, zoom: number, x: number, y: number): View {
    const factor = zoom / view.zoom;
    return { zoom, x: x - (x - view.x) * factor, y: y - (y - view.y) * factor };
}

function textureThumbnail(image: HTMLImageElement) {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 72 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
}

function TileDock({ sourceControls, textures, adjustment, actions, resultActions }: {
    sourceControls: ReactNode;
    textures?: ReactNode;
    adjustment?: ReactNode;
    actions: ReactNode;
    resultActions?: ReactNode;
}) {
    return <div className="tools-tile-dock" role="group" aria-label="平铺工具栏">
        <div className="tools-tile-dock-content">
            <div className="tools-tile-dock-media">{sourceControls}{textures}</div>
            {adjustment}
            <div className="tools-tile-actions">{actions}{resultActions}</div>
        </div>
    </div>;
}

function TilingEditor({ texture, fileName, busy, run, sourceControls, textures, resultActions }: {
    texture: HTMLImageElement;
    fileName: string;
    sourceControls: ReactNode;
    textures?: ReactNode;
    resultActions?: ReactNode;
} & Pick<AiToolControlsProps, "busy" | "run">) {
    const widthId = useId();
    const heightId = useId();
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const dragRef = useRef<{ id: number; x: number; y: number; view: View } | null>(null);
    const [initialSize] = useState<PixelSize>(() => ({
        width: Math.min(4096, Math.max(384, texture.naturalWidth * 2)),
        height: Math.min(4096, Math.max(384, texture.naturalHeight * 2)),
    }));
    const [width, setWidth] = useState<number | null>(initialSize.width);
    const [height, setHeight] = useState<number | null>(initialSize.height);
    const [view, setView] = useState(initialView);
    const [previewError, setPreviewError] = useState("");
    const validSize = width !== null && height !== null && Number.isInteger(width) && Number.isInteger(height)
        && width >= 1 && height >= 1 && width <= maxEdge && height <= maxEdge && width * height <= maxPixels;
    const outputWidth = validSize ? width : initialSize.width;
    const outputHeight = validSize ? height : initialSize.height;
    const displayScale = Math.min(1, 1280 / outputWidth, 640 / outputHeight);
    const displayWidth = Math.max(1, Math.round(outputWidth * displayScale));
    const displayHeight = Math.max(1, Math.round(outputHeight * displayScale));

    useLayoutEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        try {
            drawTiles(canvas, texture, { width: outputWidth, height: outputHeight }, view);
            setPreviewError("");
        } catch (error) {
            setPreviewError(error instanceof Error ? error.message : String(error));
        }
    }, [texture, outputWidth, outputHeight, view]);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || busy || !validSize) return;
        const zoomFromWheel = (event: WheelEvent) => {
            event.preventDefault();
            const bounds = canvas.getBoundingClientRect();
            const x = (event.clientX - bounds.left) * outputWidth / bounds.width;
            const y = (event.clientY - bounds.top) * outputHeight / bounds.height;
            const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bounds.height : 1);
            setView((previous) => {
                const zoom = Math.min(maxZoom, Math.max(minZoom, previous.zoom * Math.exp(-delta * 0.002)));
                return magnify(previous, zoom, x, y);
            });
        };
        canvas.addEventListener("wheel", zoomFromWheel, { passive: false });
        return () => canvas.removeEventListener("wheel", zoomFromWheel);
    }, [busy, outputWidth, outputHeight, validSize]);

    const startDrag = (event: PointerEvent<HTMLCanvasElement>) => {
        if (busy || !validSize || event.button !== 0 || dragRef.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        dragRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY, view };
    };
    const moveDrag = (event: PointerEvent<HTMLCanvasElement>) => {
        const start = dragRef.current;
        if (busy || !start || start.id !== event.pointerId) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        setView({
            zoom: start.view.zoom,
            x: start.view.x + (event.clientX - start.x) * outputWidth / bounds.width,
            y: start.view.y + (event.clientY - start.y) * outputHeight / bounds.height,
        });
    };

    const exportImage = () => {
        if (!validSize || previewError) return;
        run(async ({ signal, report }) => {
            signal.throwIfAborted();
            report("正在导出平铺 PNG…");
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            drawTiles(canvas, texture, { width, height }, view);
            const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
            signal.throwIfAborted();
            if (!blob) throw new Error("图片导出失败，请尝试减小导出尺寸。");
            const base = sanitizeDownloadFileName(fileName.replace(/\.[a-z0-9]{1,8}$/i, ""), "图片");
            return [{ kind: "image", file: new File([blob], `${base}-平铺-${width}x${height}.png`, { type: "image/png" }) }];
        });
    };

    return <>
        <div className="tools-tile-stage">
            <div className="tools-tile-stage-label">
                <strong title={fileName}>{fileName}</strong>
                <span>{displayScale < 1 ? "缩放预览" : "像素预览"} · {outputWidth} × {outputHeight} px</span>
            </div>
            <canvas className={`tools-tile-canvas${outputWidth >= 384 && outputHeight >= 384 ? " tools-tile-canvas--workspace" : ""}`}
                style={{ "--tools-tile-canvas-ratio": displayWidth / displayHeight } as CSSProperties}
                width={displayWidth} height={displayHeight} ref={canvasRef}
                aria-label="平铺预览" tabIndex={0} onPointerDown={startDrag} onPointerMove={moveDrag}
                onLostPointerCapture={(event) => { if (dragRef.current?.id === event.pointerId) dragRef.current = null; }}
                onKeyDown={(event) => {
                    if (busy || !validSize) return;
                    const horizontal = Number(event.key === "ArrowRight") - Number(event.key === "ArrowLeft");
                    const vertical = Number(event.key === "ArrowDown") - Number(event.key === "ArrowUp");
                    if (!horizontal && !vertical) return;
                    event.preventDefault();
                    const step = event.shiftKey ? 10 : 1;
                    setView((previous) => ({ ...previous, x: previous.x + horizontal * step, y: previous.y + vertical * step }));
                }} />
            <p className="tools-tile-gesture">拖动平移，滚轮缩放</p>
        </div>
        <TileDock sourceControls={sourceControls} textures={textures} resultActions={resultActions}
            adjustment={<div className="tools-tile-adjustment">
                <div className="tools-tile-zoom">
                    <span id={`${widthId}-zoom`}>贴图缩放 <output>{Math.round(view.zoom * 100)}%</output></span>
                    <Slider ariaLabelledByForHandle={`${widthId}-zoom`} min={minZoom * 100} max={maxZoom * 100}
                        step={1} value={Math.round(view.zoom * 100)} disabled={busy}
                        onChange={(value) => setView((previous) => magnify(previous, value / 100, outputWidth / 2, outputHeight / 2))} />
                </div>
                <div className="tools-tile-dimensions">
                    <label htmlFor={widthId}>导出宽度
                        <InputNumber id={widthId} min={1} max={maxEdge} precision={0} value={width} disabled={busy} onChange={setWidth} />
                    </label>
                    <label htmlFor={heightId}>导出高度
                        <InputNumber id={heightId} min={1} max={maxEdge} precision={0} value={height} disabled={busy} onChange={setHeight} />
                    </label>
                </div>
            </div>}
            actions={<>
                <Button icon={<RotateCcw size={16} />} onClick={() => setView(initialView)} disabled={busy || view === initialView}>重置构图</Button>
                <Button type={resultActions ? "default" : "primary"} icon={<Download size={16} />} onClick={exportImage} disabled={!validSize || !!previewError} loading={busy}>生成平铺 PNG</Button>
            </>} />
        {previewError ? <p className="tools-error" role="alert">{previewError}</p> : null}
        {!validSize ? <p className="tools-error" role="alert">宽高须在 1–8192 像素内，面积最多 1677 万像素。</p> : null}
    </>;
}

export function ToolImageTile({ source, previewUrl, previewError, busy, sourceControls, onBrowseSource, onChooseFile, resultActions, run }:
    AiToolControlsProps & {
        previewError?: string;
        sourceControls: ReactNode;
        onBrowseSource?: () => void;
        onChooseFile: (file: File) => void;
        resultActions?: ReactNode;
    }) {
    const sourceKey = source?.resourceId || source?.url || "";
    const sourceName = source?.name || "贴图";
    const [textures, setTextures] = useState<Texture[]>([]);
    const [selected, setSelected] = useState<{ from: string; key: string }>();
    const [failedUrl, setFailedUrl] = useState("");

    useEffect(() => {
        if (!previewUrl || !sourceKey) return;
        const image = new Image();
        image.crossOrigin = "anonymous";
        image.onload = () => {
            if (!image.naturalWidth || !image.naturalHeight) { setFailedUrl(previewUrl); return; }
            let thumbnail: string;
            try { thumbnail = textureThumbnail(image); }
            catch { setFailedUrl(previewUrl); return; }
            const texture = { image, key: sourceKey, name: sourceName, thumbnail };
            setTextures((previous) => {
                if (previous.some((item) => item.key === sourceKey)) return previous.map((item) => item.key === sourceKey ? texture : item);
                return [...previous, texture];
            });
            setFailedUrl("");
        };
        image.onerror = () => setFailedUrl(previewUrl);
        image.src = previewUrl;
        return () => { image.onload = null; image.onerror = null; };
    }, [previewUrl, sourceKey, sourceName]);

    const activeKey = selected?.from === sourceKey ? selected.key : sourceKey;
    const texture = textures.find((item) => item.key === activeKey);
    const loadError = previewError || (failedUrl && failedUrl === previewUrl ? "无法读取此贴图，请重新选取。" : "");
    const textureChooser = textures.length > 1 ? <div className="tools-tile-textures" role="group" aria-label="切换贴图">
        {textures.map((item) => <button key={item.key} type="button" title={item.name} aria-pressed={item.key === activeKey} disabled={busy}
            onClick={() => setSelected({ from: sourceKey, key: item.key })}>
            <img src={item.thumbnail} alt="" />
            <span>{item.name}</span>
        </button>)}
    </div> : null;

    return <section className="tools-tile-workspace" aria-label="图片平铺工作台"
        onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
        onDrop={(event) => {
            event.preventDefault();
            const file = event.dataTransfer.files[0];
            if (file && !busy) onChooseFile(file);
        }}>
        {texture ? <TilingEditor key={texture.key} texture={texture.image} fileName={texture.name} busy={busy} run={run}
            sourceControls={sourceControls} textures={textureChooser} resultActions={resultActions} /> : <>
            <div className="tools-tile-stage tools-tile-empty">
                <span className="tools-tile-symbol"><Grid3X3 size={28} aria-hidden="true" /></span>
                <h2>从一块纹理，到无限延伸</h2>
                {loadError ? <p className="tools-error" role="alert">{loadError}</p> :
                    source ? <p role="status">正在读取贴图…</p> : <p>放入图片，检查重复效果与拼接边缘。<br />拖动画面、调整大小，再把当前构图带回画布。</p>}
                {onBrowseSource ? <Button icon={<ImagePlus size={16} />} disabled={busy} onClick={onBrowseSource}>选择贴图</Button> : null}
            </div>
            <TileDock sourceControls={sourceControls} textures={textureChooser} resultActions={resultActions}
                actions={<Button icon={<Download size={16} />} disabled>生成平铺 PNG</Button>} />
        </>}
    </section>;
}
