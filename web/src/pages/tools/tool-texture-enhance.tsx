import { Button } from "antd";
import { ImagePlus, Images, RotateCcw, ScanLine, SlidersHorizontal, Sparkles } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { sanitizeDownloadFileName } from "@/lib/canvas/canvas-media-download";
import type { AiToolControlsProps, AiToolResult } from "./tools-ai-contract";
import {
    drawEnhancedTexture,
    resolveTextureSettings,
    textureAdjustments,
    validateTextureDimensions,
    type TextureAdjustments,
    type TextureStyle,
} from "./tool-texture-enhance-render";
import "./tool-texture-enhance.css";

const styleChoices = [
    { value: "natural", label: "柔和" },
    { value: "balanced", label: "均衡" },
    { value: "cinematic", label: "浓郁" },
] as const;

const modeChoices = [
    { value: "compare", label: "滑动对比" },
    { value: "original", label: "原图" },
    { value: "enhanced", label: "处理后" },
] as const;

const adjustmentsFields = [
    { key: "brightness", label: "亮度", min: -45, max: 45 },
    { key: "contrast", label: "对比", min: -45, max: 45 },
    { key: "saturate", label: "饱和度", min: -45, max: 45 },
    { key: "detail", label: "细节", min: -45, max: 70 },
] as const;

type PreviewMode = typeof modeChoices[number]["value"];

export function ToolTextureEnhance({
    source, previewUrl, previewError, busy, sourceControls, onBrowseSource, onChooseFile, result, resultActions, run,
}: AiToolControlsProps & {
    previewError?: string;
    sourceControls: ReactNode;
    onBrowseSource?: () => void;
    onChooseFile: (file: File) => void;
    result?: AiToolResult;
    resultActions?: ReactNode;
}) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [decoded, setDecoded] = useState<{ url: string; image?: HTMLImageElement }>();
    const [style, setStyle] = useState<TextureStyle>("natural");
    const [intensity, setIntensity] = useState(50);
    const [adjustments, setAdjustments] = useState<TextureAdjustments>(textureAdjustments);
    const [mode, setMode] = useState<PreviewMode>("compare");
    const [split, setSplit] = useState(50);
    const [exported, setExported] = useState("");
    const [paintError, setPaintError] = useState("");

    useEffect(() => {
        if (!previewUrl) return;
        const image = new Image();
        image.crossOrigin = "anonymous";
        image.onload = () => setDecoded({ url: previewUrl, image });
        image.onerror = () => setDecoded({ url: previewUrl });
        image.src = previewUrl;
        return () => { image.onload = null; image.onerror = null; };
    }, [previewUrl]);

    const selection = decoded?.url === previewUrl ? decoded : undefined;
    const image = selection?.image;
    const failed = previewError || (selection && !image ? "无法读取原图，请重新选择。" : "");
    const current = JSON.stringify([previewUrl, style, intensity, adjustments]);
    let sizeError = "";
    if (image) {
        try { validateTextureDimensions(image.naturalWidth, image.naturalHeight); }
        catch (error) { sizeError = error instanceof Error ? error.message : String(error); }
    }

    useEffect(() => {
        if (!image) return;
        const frame = requestAnimationFrame(() => {
            if (!canvasRef.current) return;
            try {
                drawEnhancedTexture(canvasRef.current, image, resolveTextureSettings(style, intensity, adjustments), 1200);
                setPaintError("");
            } catch (error) {
                setPaintError(error instanceof Error ? error.message : "无法生成预览。");
            }
        });
        return () => cancelAnimationFrame(frame);
    }, [image, style, intensity, adjustments]);

    const process = () => {
        if (!image || sizeError || paintError) return;
        const settings = resolveTextureSettings(style, intensity, adjustments);
        run(async ({ signal, report }) => {
            signal.throwIfAborted();
            report("正在按原尺寸处理图片…");
            // Give the action state a chance to paint before processing the full-size buffer.
            await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
            signal.throwIfAborted();
            const output = document.createElement("canvas");
            drawEnhancedTexture(output, image, settings);
            const blob = await new Promise<Blob | null>((resolve) => output.toBlob(resolve, "image/png"));
            output.width = 1;
            output.height = 1;
            signal.throwIfAborted();
            if (!blob) throw new Error("无法导出质感增强结果。");
            const name = sanitizeDownloadFileName(source?.name.replace(/\.[a-z0-9]{1,8}$/i, "") || "图片", "图片");
            setExported(current);
            return [{ kind: "image", file: new File([blob], `${name}-质感增强.png`, { type: "image/png" }) }];
        });
    };
    const controlsDisabled = busy;
    const resultCurrent = result && exported === current;
    const errorMessage = image ? sizeError || paintError : "";

    return <section className="tools-texture-workspace" aria-label="质感增强工作区">
        <div className="tools-texture-stage"
            onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
            onDrop={(event) => {
                event.preventDefault();
                const file = event.dataTransfer.files[0];
                if (file && !busy) onChooseFile(file);
            }}>
            {image ? <>
                <div className="tools-texture-stage-toolbar">
                    <div className="tools-texture-segment" role="group" aria-label="效果对比">
                        {modeChoices.map((choice) => <button key={choice.value} type="button" aria-pressed={mode === choice.value}
                            onClick={() => setMode(choice.value)}>{choice.label}</button>)}
                    </div>
                    <small>{image.naturalWidth} × {image.naturalHeight} px</small>
                </div>
                <figure className="tools-texture-image-frame" data-mode={mode} style={{
                    "--texture-ratio": image.naturalWidth / image.naturalHeight,
                    "--texture-split": `${split}%`,
                } as CSSProperties}>
                    <img src={previewUrl} alt="原图预览" crossOrigin="anonymous" draggable={false} />
                    <div className="tools-texture-image-after">
                        <canvas ref={canvasRef} role="img" aria-label="处理后预览" />
                    </div>
                    {mode === "compare" ? <>
                        <span className="tools-texture-image-label tools-texture-image-label-original">原图</span>
                        <span className="tools-texture-image-label tools-texture-image-label-enhanced">处理后</span>
                        <span className="tools-texture-comparison-line" aria-hidden="true"><ScanLine size={14} /></span>
                        <input className="tools-texture-comparison-input" type="range" min={0} max={100}
                            value={split} aria-label="原图与处理后分界" onChange={(event) => setSplit(event.currentTarget.valueAsNumber)} />
                    </> : null}
                </figure>
            </> : <div className="tools-texture-empty">
                <Sparkles size={32} aria-hidden="true" />
                <h2>调整颜色与纹理细节</h2>
                {failed ? <p className="tools-error" role="alert">{failed}</p> :
                    <p>{source ? "正在读取原图…" : "拖入一张图片开始，处理后保留原始尺寸。"}</p>}
                {onBrowseSource ? <Button icon={<ImagePlus size={16} />} disabled={busy} onClick={onBrowseSource}>选择图片</Button> : null}
            </div>}
        </div>
        <div className="tools-texture-material">
            {source?.name ? <span title={source.name}><Images size={16} />{source.name}</span> : null}
            {sourceControls}
        </div>
        <div className="tools-texture-dock">
            <div className="tools-texture-setting">
                <span>质感风格</span>
                <div className="tools-texture-segment" role="group" aria-label="质感风格">
                    {styleChoices.map((choice) => <button key={choice.value} type="button" disabled={controlsDisabled}
                        aria-pressed={style === choice.value} onClick={() => setStyle(choice.value)}>{choice.label}</button>)}
                </div>
            </div>
            <label className="tools-texture-setting tools-texture-range">
                <span>增强强度 <output>{intensity}%</output></span>
                <input type="range" min={0} max={100} step={5} value={intensity} aria-label="增强强度"
                    disabled={controlsDisabled} onChange={(event) => setIntensity(event.currentTarget.valueAsNumber)} />
            </label>
            <Button type={resultCurrent ? "default" : "primary"} icon={<Sparkles size={16} />} loading={busy}
                disabled={!image || Boolean(errorMessage)} onClick={process}>{resultCurrent ? "再次处理" : "开始处理"}</Button>
            {resultCurrent ? resultActions : null}
            {errorMessage ? <p className="tools-error" role="alert">{errorMessage}</p> : null}
        </div>
        <details className="tools-texture-adjustments">
            <summary><SlidersHorizontal size={15} />微调色调与细节</summary>
            <div className="tools-texture-adjustment-grid">
                {adjustmentsFields.map(({ key, label, min, max }) => <label className="tools-texture-setting tools-texture-range" key={key}>
                    <span>{label}<output>{adjustments[key] > 0 ? "+" : ""}{adjustments[key]}</output></span>
                    <input type="range" min={min} max={max} step={1} value={adjustments[key]} aria-label={label}
                        disabled={controlsDisabled} onChange={(event) => {
                            const next = event.currentTarget.valueAsNumber;
                            setAdjustments((previous) => ({ ...previous, [key]: next }));
                        }} />
                </label>)}
                <Button type="text" icon={<RotateCcw size={15} />} disabled={controlsDisabled} onClick={() => {
                    setAdjustments(textureAdjustments);
                    setIntensity(50);
                    setStyle("natural");
                }}>复位</Button>
            </div>
        </details>
    </section>;
}
