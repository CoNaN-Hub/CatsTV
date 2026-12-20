import { useInlineImageControls } from "./use-inline-image-controls";
import { useImageStroke } from "./use-image-stroke";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { Brush, Eraser, LoaderCircle, RotateCcw, Settings2, WandSparkles, X } from "lucide-react";

import { ImageSettingsPanel } from "@/components/image-settings-panel";
import { ModelPicker } from "@/components/model-picker";
import { Tooltip } from "@/components/ui/base/tooltip";
import { AppModal } from "@/components/ui/product/app-modal";
import { canvasThemes, type CanvasTheme } from "@/lib/canvas-theme";
import { defaultImageParamsForModel, initialMaskEditConfig } from "@/lib/model-selection";
import type { EditRoute } from "@/lib/canvas/image-edit";
import { useVisualToolModels } from "@/services/tool-generation/visual-models";
import { routeFor } from "@/services/tool-generation/visual-routing";
import { imageToolModelConfig } from "@/pages/tools/tools-ai-models";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import type { AiConfig } from "@/stores/use-config-store";

export type CanvasImageMaskEditPayload = {
    prompt: string;
    maskDataUrl: string;
    route?: EditRoute;
    onProgress?: (text: string) => void;
    generationConfig?: Partial<Pick<AiConfig, "model" | "imageModel" | "size" | "quality" | "count" | "transparentBackground">>;
};

type DrawMode = "paint" | "erase";
const defaultBrushSize = 100;
const maskFillColor = "rgba(37, 99, 235, .38)";
const maskBorderColor = "rgba(255, 255, 255, .72)";

export function CanvasImageMaskEditor({ imageDimensions, scale, config, onCancel, onConfirm }: {
    imageDimensions: { width: number; height: number };
    scale: number;
    config: AiConfig;
    onCancel: () => void;
    onConfirm: (payload: CanvasImageMaskEditPayload) => void | Promise<void>;
}) {
    const editorRef = useInlineImageControls();
    const [prompt, setPrompt] = useState("");
    const [error, setError] = useState("");
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [generationConfig, setGenerationConfig] = useState<AiConfig>(() => initialMaskEditConfig(config));
    const { pickerConfig, requirements } = imageToolModelConfig(config, 1, true);
    const { models, loading } = useVisualToolModels("mask");
    const compatible = models.filter(m => !m.supportsMask || pickerConfig.models.includes(m.id));
    const [chosen, choose] = useState<string>();
    const current = generationConfig.imageModel || generationConfig.model;
    const selected = chosen ?? (loading ? "" : compatible[0]?.id ?? pickerConfig.models[0] ?? "");
    const selectedModel = compatible.find(item => item.id === selected);
    const guided = selectedModel && !selectedModel.supportsMask;
    const ready = !!selectedModel || pickerConfig.models.includes(selected);
    const selectModel = (model: string) => {
        choose(model);
        setError("");
        if (pickerConfig.models.includes(model)) setGenerationConfig({ ...config, model, imageModel: model, ...defaultImageParamsForModel(config, model) });
    };
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [progress, setProgress] = useState("");
    const theme = canvasThemes[useActiveTheme()];
    const drawing = useImageMaskDrawing(imageDimensions, theme, "", () => setError(""));

    useEffect(() => {
        setPrompt(""); setError(""); setSettingsOpen(false);
    }, [imageDimensions.height, imageDimensions.width]);
    useEffect(() => {
        const keydown = (event: KeyboardEvent) => { if (!isSubmitting && event.key === "Escape") settingsOpen ? setSettingsOpen(false) : onCancel(); };
        window.addEventListener("keydown", keydown);
        return () => window.removeEventListener("keydown", keydown);
    }, [onCancel, settingsOpen, isSubmitting]);

    const submit = async () => {
        if (isSubmitting) return;
        if (!ready) return setError(loading ? "正在检测可用模型…" : "请在设置中选择支持局部重绘的图片模型。");
        const nextPrompt = prompt.trim();
        if (!nextPrompt) return setError("请输入修改要求");
        const maskDataUrl = drawing.exportMask();
        if (!maskDataUrl) return setError("请先涂抹局部区域");
        setError("");
        setSettingsOpen(false);
        setProgress("正在读取原图…");
        setIsSubmitting(true);
        try {
            await onConfirm({ prompt: nextPrompt, maskDataUrl, onProgress: setProgress, route: guided ? routeFor(selectedModel, "mask", imageDimensions.width, imageDimensions.height) : undefined, generationConfig: {
                model: selected, imageModel: selected,
                ...(!guided && current === selected ? { size: generationConfig.size, quality: generationConfig.quality, count: generationConfig.count, transparentBackground: generationConfig.transparentBackground } : {}),
            } });
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : "局部重绘失败，请重试。");
        } finally { setIsSubmitting(false); setProgress(""); }
    };
    const inverseScale = 1 / Math.max(scale, 0.01);
    const screenTransform = `translateX(-50%) scale(var(--canvas-live-inverse-scale, ${inverseScale}))`;
    const barStyle = { background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text };

    return <div ref={editorRef} data-canvas-keyboard-scope data-image-mask-edit-inline="true" className="absolute inset-0 z-[calc(var(--node-z-overlay)+3)] overflow-visible rounded-[inherit]" onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
        <div inert={isSubmitting} className="contents">{drawing.canvases}</div>

        <div inert={isSubmitting} data-canvas-live-scale data-canvas-no-zoom="true" className="absolute bottom-[calc(100%+14px)] left-1/2 flex h-14 items-center gap-1 rounded-2xl border p-1.5 shadow-2xl backdrop-blur-xl" style={{ ...barStyle, transform: screenTransform, transformOrigin: "center bottom" }}>
            <ToolButton title="关闭局部重绘" theme={theme} onClick={onCancel}><X /></ToolButton><Divider theme={theme} />
            {drawing.tools}
        </div>

        <div data-canvas-live-scale data-canvas-no-zoom="true" className="absolute left-1/2 top-[calc(100%+14px)] flex w-[min(520px,90vw)] items-center gap-1.5 rounded-2xl border p-1.5 shadow-2xl backdrop-blur-xl" style={{ ...barStyle, transform: screenTransform, transformOrigin: "center top" }}>
            <div className="relative min-w-0 flex-1">
                <input aria-label="局部重绘要求" disabled={isSubmitting} type="text" value={prompt} placeholder="描述选中区域需要如何修改…" onChange={(event) => { setPrompt(event.target.value); setError(""); }} onKeyDown={(event) => { event.stopPropagation(); if (event.key === "Enter") void submit(); }} className="block h-9 w-full rounded-xl border px-3 text-sm outline-none placeholder:opacity-50" style={{ background: theme.toolbar.itemHover, borderColor: theme.node.stroke, color: theme.node.text }} />
                {error || progress ? <div role={error ? "alert" : "status"} className="absolute left-1 top-[calc(100%+8px)] w-max max-w-full rounded-lg border px-2 py-1 text-xs font-medium shadow-lg" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: error ? theme.accent.danger : theme.node.text }}>{error || progress}</div> : null}
            </div>
            <div className="relative">
                <button type="button" aria-label="局部重绘设置" disabled={isSubmitting} title="局部重绘设置" onClick={() => setSettingsOpen((value) => !value)} className="grid size-9 place-items-center rounded-xl transition hover:opacity-85" style={{ background: settingsOpen ? theme.toolbar.activeBg : "transparent", color: settingsOpen ? theme.toolbar.activeText : theme.toolbar.item }}><Settings2 className="size-4" /></button>
                {settingsOpen ? <div className="absolute bottom-11 right-0 w-80 space-y-3 rounded-2xl border p-3 shadow-2xl" style={{ background: theme.spatial.elevated, borderColor: theme.toolbar.border, color: theme.node.text }} onPointerDown={(event) => event.stopPropagation()}>
                    {compatible.some(model => !model.supportsMask) ? <select aria-label="局部重绘模型" disabled={isSubmitting} value={ready ? selected : ""} className="h-9 w-full rounded-lg px-2 text-sm" style={{ background: theme.toolbar.itemHover }} onChange={event => selectModel(event.target.value)}>
                        {!ready && <option value="">选择图片模型</option>}
                        {compatible.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
                    </select> : <ModelPicker variant="canvas" config={pickerConfig} value={ready ? selected : ""} requirements={requirements} capability="image" fullWidth onChange={selectModel} />}
                    {!ready ? <small role="status">{loading ? "正在检测可用模型…" : "请接入支持参考图编辑的模型。"}</small>
                        : guided ? <small>将选区标在参考图上交给 {selectedModel.label}，完成后还原选区外像素。可能消耗渠道额度。</small>
                        : <ImageSettingsPanel config={generationConfig} showTitle={false} showCount={false} className="space-y-3" theme={theme} onConfigChange={(key, value) => setGenerationConfig((current) => ({ ...current, [key]: value }))} />}
                </div> : null}
            </div>
            <button type="button" aria-label={isSubmitting ? "正在修改" : "AI 修改"} title={isSubmitting ? "正在修改" : "AI 修改"} disabled={isSubmitting} onClick={() => void submit()} className="grid size-9 place-items-center rounded-xl transition hover:opacity-90 disabled:cursor-wait disabled:opacity-60" style={{ background: theme.accent.primary, color: theme.accent.onPrimary }}>{isSubmitting ? <LoaderCircle className="size-4 animate-spin" /> : <WandSparkles className="size-4" />}</button>
        </div>
    </div>;
}


// 工具箱和画布共用画笔坐标、像素合成与蒙版文件格式。
function useImageMaskDrawing(imageDimensions: { width: number; height: number } | undefined, theme: CanvasTheme, initialMask: string, onInteraction: () => void) {
    const maskCanvasRef = useRef<HTMLCanvasElement>(null);
    const previewCanvasRef = useRef<HTMLCanvasElement>(null);
    const lastPoint = useRef<{ x: number; y: number } | null>(null);
    const [brushSize, setBrushSize] = useState(defaultBrushSize);
    const [mode, setMode] = useState<DrawMode>("paint");
    const width = imageDimensions?.width;
    const height = imageDimensions?.height;
    const [restoring, setRestoring] = useState(false);

    useEffect(() => {
        setBrushSize(defaultBrushSize);
        setMode("paint");
        clearCanvas(maskCanvasRef.current);
        clearCanvas(previewCanvasRef.current);
        const canvas = maskCanvasRef.current;
        const context = canvas?.getContext("2d");
        setRestoring(Boolean(initialMask && canvas && context));
        if (!initialMask || !canvas || !context) return;
        const original = new Image();
        original.onload = () => {
            context.save();
            context.globalCompositeOperation = "source-over";
            context.fillStyle = "#000";
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.globalCompositeOperation = "destination-out";
            context.drawImage(original, 0, 0, canvas.width, canvas.height);
            context.restore();
            renderMaskPreview(canvas, previewCanvasRef.current, canvasHasPaint(canvas));
            setRestoring(false);
        };
        original.onerror = () => setRestoring(false);
        original.src = initialMask;
        return () => { original.onload = null; original.onerror = null; };
    }, [height, initialMask, width]);

    const draw = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        const point = readCanvasPoint(event.currentTarget, event.clientX, event.clientY);
        const context = maskCanvasRef.current?.getContext("2d");
        if (!context) return;
        context.lineCap = "round"; context.lineJoin = "round"; context.lineWidth = brushSize;
        context.globalCompositeOperation = mode === "paint" ? "source-over" : "destination-out";
        context.strokeStyle = "#000"; context.fillStyle = "#000";
        drawMaskStroke(context, lastPoint.current || point, point, brushSize);
        if (maskCanvasRef.current) renderMaskPreview(maskCanvasRef.current, previewCanvasRef.current);
        lastPoint.current = point;
        onInteraction();
    };
    const stroke = useImageStroke(draw, draw, () => {
        lastPoint.current = null;
        if (maskCanvasRef.current) renderMaskPreview(maskCanvasRef.current, previewCanvasRef.current, canvasHasPaint(maskCanvasRef.current));
    });
    const resetMask = () => { clearCanvas(maskCanvasRef.current); clearCanvas(previewCanvasRef.current); onInteraction(); };

    return {
        restoring,
        exportMask() {
            const canvas = maskCanvasRef.current;
            return canvas && canvasHasPaint(canvas) ? buildEditMask(canvas) : "";
        },
        canvases: imageDimensions ? <>
            <canvas ref={maskCanvasRef} width={imageDimensions.width} height={imageDimensions.height} className="hidden" />
            <canvas ref={previewCanvasRef} width={imageDimensions.width} height={imageDimensions.height} aria-label="局部重绘蒙版" className="absolute inset-0 h-full w-full cursor-crosshair touch-none rounded-[inherit]" {...(restoring ? {} : stroke)} />
        </> : null,
        tools: <>
            <ToolButton title="画笔" active={mode === "paint"} theme={theme} onClick={() => setMode("paint")}><Brush /></ToolButton>
            <ToolButton title="擦除" active={mode === "erase"} theme={theme} onClick={() => setMode("erase")}><Eraser /></ToolButton>
            <input aria-label="笔刷大小" type="range" min={8} max={160} step={2} value={brushSize} onChange={(event) => setBrushSize(Number(event.target.value))} className="mx-2 w-24 accent-current" />
            <span className="w-11 text-center text-xs tabular-nums" style={{ color: theme.node.muted }}>{brushSize}px</span><Divider theme={theme} />
            <ToolButton title="重置蒙版" theme={theme} onClick={resetMask}><RotateCcw /></ToolButton>
        </>,
    };
}

export function ImageMaskSelectionDialog({ imageUrl, initialMask, onCancel, onConfirm }: {
    imageUrl: string;
    initialMask: string;
    onCancel: () => void;
    onConfirm: (maskDataUrl: string) => void;
}) {
    const [dimensions, setDimensions] = useState<{ width: number; height: number }>();
    const [error, setError] = useState("");
    const theme = canvasThemes[useActiveTheme()];
    const drawing = useImageMaskDrawing(dimensions, theme, initialMask, () => setError(""));
    const width = dimensions ? `min(100%, ${dimensions.width}px, calc(50dvh * ${dimensions.width / dimensions.height}))` : undefined;

    return <AppModal open title="涂抹重绘区域" width={760} scrollBody cancelText="取消" okText="使用选区"
        okButtonProps={{ disabled: !dimensions || drawing.restoring }} onCancel={onCancel} onOk={() => {
            const maskDataUrl = drawing.exportMask();
            if (maskDataUrl) onConfirm(maskDataUrl);
            else setError("请先涂抹局部区域");
        }}>
        <div data-canvas-keyboard-scope className="grid gap-3">
            <div role="toolbar" aria-label="蒙版工具" className="flex flex-wrap items-center justify-center gap-1" style={{ color: theme.node.text }}>
                {drawing.tools}
            </div>
            <div className="relative mx-auto max-w-full" style={{ width }}>
                <img src={imageUrl} alt="待重绘图片" draggable={false} className="block max-h-[50dvh] max-w-full" style={width ? { width: "100%" } : undefined}
                    onLoad={(event) => setDimensions({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
                    onError={() => setError("无法读取待重绘图片")} />
                {drawing.canvases}
            </div>
            {error ? <p role="alert" className="m-0 text-sm" style={{ color: theme.accent.danger }}>{error}</p> : null}
        </div>
    </AppModal>;
}

function Divider({ theme }: { theme: CanvasTheme }) { return <span className="mx-1 h-7 w-px" style={{ background: theme.toolbar.border }} />; }
function ToolButton({ title, active, theme, children, onClick }: { title: string; active?: boolean; theme: CanvasTheme; children: ReactNode; onClick: () => void }) { return <Tooltip title={title}><button type="button" aria-label={title} aria-pressed={active} className="grid size-10 place-items-center rounded-xl transition hover:opacity-85" style={{ background: active ? theme.toolbar.activeBg : "transparent", color: active ? theme.toolbar.activeText : theme.toolbar.item }} onClick={onClick}>{children}</button></Tooltip>; }
function readCanvasPoint(canvas: HTMLCanvasElement, clientX: number, clientY: number) { const rect = canvas.getBoundingClientRect(); return { x: (clientX - rect.left) / Math.max(1, rect.width) * canvas.width, y: (clientY - rect.top) / Math.max(1, rect.height) * canvas.height }; }
function clearCanvas(canvas: HTMLCanvasElement | null) { const context = canvas?.getContext("2d"); if (canvas && context) context.clearRect(0, 0, canvas.width, canvas.height); }
function drawMaskStroke(context: CanvasRenderingContext2D, from: { x: number; y: number }, to: { x: number; y: number }, size: number) { context.beginPath(); if (from.x === to.x && from.y === to.y) { context.arc(to.x, to.y, size / 2, 0, Math.PI * 2); context.fill(); } else { context.moveTo(from.x, from.y); context.lineTo(to.x, to.y); context.stroke(); } }
function canvasHasPaint(canvas: HTMLCanvasElement) { const data = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height).data; if (!data) return false; for (let index = 3; index < data.length; index += 4) if (data[index] > 0) return true; return false; }
function renderMaskPreview(maskCanvas: HTMLCanvasElement, previewCanvas: HTMLCanvasElement | null, withBorder = false) { const context = previewCanvas?.getContext("2d"); if (!previewCanvas || !context) return; context.clearRect(0, 0, previewCanvas.width, previewCanvas.height); context.fillStyle = maskFillColor; context.fillRect(0, 0, previewCanvas.width, previewCanvas.height); context.globalCompositeOperation = "destination-in"; context.drawImage(maskCanvas, 0, 0); context.globalCompositeOperation = "source-over"; if (withBorder) drawDashedMaskBorder(context, maskCanvas); }
function drawDashedMaskBorder(context: CanvasRenderingContext2D, maskCanvas: HTMLCanvasElement) { const maskContext = maskCanvas.getContext("2d"); if (!maskContext) return; const { width, height } = maskCanvas; const data = maskContext.getImageData(0, 0, width, height).data; const step = Math.max(1, Math.round(Math.max(width, height) / 1200)); const dash = step * 8; const period = dash + step * 5; context.save(); context.fillStyle = maskBorderColor; for (let y = step; y < height - step; y += step) for (let x = step; x < width - step; x += step) { const offset = (y * width + x) * 4 + 3; if (data[offset] === 0 || !isMaskEdge(data, width, x, y, step) || (x + y) % period > dash) continue; context.fillRect(x - step / 2, y - step / 2, Math.max(1.5, step), Math.max(1.5, step)); } context.restore(); }
function isMaskEdge(data: Uint8ClampedArray, width: number, x: number, y: number, step: number) { return data[((y - step) * width + x) * 4 + 3] === 0 || data[((y + step) * width + x) * 4 + 3] === 0 || data[(y * width + x - step) * 4 + 3] === 0 || data[(y * width + x + step) * 4 + 3] === 0; }
function buildEditMask(selectionCanvas: HTMLCanvasElement) { const canvas = document.createElement("canvas"); canvas.width = selectionCanvas.width; canvas.height = selectionCanvas.height; const context = canvas.getContext("2d"); if (!context) return selectionCanvas.toDataURL("image/png"); context.fillStyle = "#fff"; context.fillRect(0, 0, canvas.width, canvas.height); const selection = selectionCanvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height); if (!selection) return canvas.toDataURL("image/png"); const mask = context.getImageData(0, 0, canvas.width, canvas.height); for (let index = 3; index < mask.data.length; index += 4) if (selection.data[index] > 0) mask.data[index] = 0; context.putImageData(mask, 0, 0); return canvas.toDataURL("image/png"); }
