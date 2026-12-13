import { ArrowLeftRight, Download, History, ImagePlus, LoaderCircle, Send, Square, WandSparkles, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { sanitizeDownloadFileName } from "@/lib/canvas/canvas-media-download";
import type { AiToolControlsProps, AiToolResult } from "./tools-ai-contract";
import { DualBackgroundHistory, dualInputLabels, type DualHistoryImage, type DualInputKind } from "./tool-dual-background-history";
import { DualBackgroundPreview, type DualPreviewImage, type DualPreviewTab } from "./tool-dual-background-preview";
import { createAlphaPreview, imageSize, recoverTransparentImage } from "./tool-dual-background-render";
import { validateDualBackgroundSize } from "./tool-dual-background-pixels";
import "./tool-dual-background.css";

const orderedSlots = ["white", "black"] as const;
type SlotInput = { file: File; name: string } | DualHistoryImage;

function useImageInfo(input?: SlotInput | null) {
    const [record, setRecord] = useState<{ input: SlotInput; url?: string; image?: HTMLImageElement; error?: string }>();
    useEffect(() => {
        if (!input) return;
        const localUrl = "file" in input ? URL.createObjectURL(input.file) : undefined;
        const url = "url" in input ? input.url : localUrl || "";
        const image = new Image();
        image.crossOrigin = "anonymous";
        image.onload = () => setRecord({ input, url, image });
        image.onerror = () => setRecord({ input, error: "无法读取图片，请重新选择。" });
        image.src = url;
        return () => {
            image.onload = null;
            image.onerror = null;
            if (localUrl) URL.revokeObjectURL(localUrl);
        };
    }, [input]);
    return input && record?.input === input ? record : undefined;
}

function toPreview(image: ReturnType<typeof useImageInfo>): DualPreviewImage | undefined {
    if (!image?.url || !image.image) return;
    return { url: image.url, ...imageSize(image.image) };
}

export function ToolDualBackground({
    source, previewUrl, previewError, busy, run, result, resultActions, onClearResult, onCancelProcessing,
    historyOpen, onHistoryOpenChange,
}: AiToolControlsProps & {
    previewError?: string;
    sourceControls?: ReactNode;
    onBrowseSource?: () => void;
    onChooseFile?: (file: File) => void;
    result?: AiToolResult;
    resultActions?: ReactNode;
    onClearResult?: () => void;
    onCancelProcessing?: () => void;
    historyOpen?: boolean;
    onHistoryOpenChange?: (open: boolean) => void;
}) {
    const inputRefs = useRef<Record<DualInputKind, HTMLInputElement | null>>({ white: null, black: null });
    const [whiteInput, setWhiteInput] = useState<SlotInput | null>(null);
    const [blackInput, setBlackInput] = useState<SlotInput | null>();
    const [slot, setSlot] = useState<DualInputKind>("white");
    const [localHistoryOpen, setLocalHistoryOpen] = useState(false);
    const [tab, setTab] = useState<DualPreviewTab>("result");
    const [processing, setProcessing] = useState(false);
    const [removeHaze, setRemoveHaze] = useState(false);
    const [threshold, setThreshold] = useState(12);
    const [correctBackground, setCorrectBackground] = useState(false);
    const [inputError, setInputError] = useState("");
    const [maskState, setMaskState] = useState<{ uri: string; mask: SlotInput }>();
    const [maskError, setMaskError] = useState("");
    const linked = useMemo(() => previewUrl ? { url: previewUrl, name: source?.name || "当前画布素材" } : null, [previewUrl, source?.name]);
    const resolvedBlack = blackInput === undefined ? linked : blackInput;
    const white = useImageInfo(whiteInput);
    const black = useImageInfo(resolvedBlack);
    const resultInput = useMemo(() => result ? { file: result.file, name: result.file.name } : undefined, [result?.file]);
    const generated = useImageInfo(resultInput);
    const mask = useImageInfo(maskState?.uri === generated?.url ? maskState?.mask : undefined);
    const showHistory = historyOpen ?? localHistoryOpen;
    const preview = toPreview({ result: generated, white, black, mask }[tab]);

    useEffect(() => {
        if (tab !== "mask" || !generated?.image || !generated.url) return;
        let active = true;
        setMaskError("");
        void createAlphaPreview(generated.image).then(({ file }) => {
            if (active) setMaskState({ uri: generated.url!, mask: { file: new File([file], "透明度蒙版.png"), name: "透明度蒙版" } });
        }, () => {
            if (active) setMaskError("无法生成蒙版预览。");
        });
        return () => { active = false; };
    }, [tab, generated?.url, generated?.image]);

    function toggleHistory(open: boolean) {
        setLocalHistoryOpen(open);
        onHistoryOpenChange?.(open);
    }

    function setSlotInput(kind: DualInputKind, input: SlotInput | null) {
        if (busy) return;
        setInputError("");
        setTab(input ? kind : "result");
        setMaskState(undefined);
        if (kind === "white") setWhiteInput(input);
        else setBlackInput(input);
        onClearResult?.();
    }

    function upload(kind: DualInputKind, file: File) {
        if (busy) return;
        if (!file.type.startsWith("image/") && !/\.(png|jpe?g|webp|gif|bmp|avif|heic|heif|svg)$/i.test(file.name)) {
            setInputError(`请选择${dualInputLabels[kind]}的图片文件。`);
            return;
        }
        setSlotInput(kind, { file, name: file.name });
    }

    let dimensionsError = "";
    if (black?.image && white?.image) {
        try { validateDualBackgroundSize(imageSize(black.image), imageSize(white.image)); }
        catch (error) { dimensionsError = error instanceof Error ? error.message : "无法读取双图尺寸。"; }
    }

    function process() {
        if (!white?.image || !black?.image || dimensionsError || busy) return;
        const whiteImage = white.image;
        const blackImage = black.image;
        run(async ({ signal, report }) => {
            signal.throwIfAborted();
            setProcessing(true);
            setInputError("");
            report("正在还原透明通道…");
            try {
                const png = await recoverTransparentImage(blackImage, whiteImage, {
                    correctBackground, hazeThreshold: removeHaze ? threshold : 0,
                }, signal);
                signal.throwIfAborted();
                const stem = sanitizeDownloadFileName(resolvedBlack?.name.replace(/\.[a-z0-9]{1,8}$/i, "") || "图片", "图片");
                setTab("result");
                setMaskState(undefined);
                return [{ kind: "image", file: new File([png], `${stem}-透明.png`, { type: "image/png" }) }];
            } finally {
                setProcessing(false);
            }
        });
    }

    const errors = inputError || dimensionsError || white?.error || black?.error ||
        (blackInput === undefined ? previewError : "") || (tab === "mask" ? maskError : "");
    return <section className="tools-dual-workspace" aria-label="黑白图抠图工作区">
        {historyOpen === undefined ? <div className="tools-dual-history-trigger"><button className="tools-dual-button"
            type="button" aria-expanded={showHistory} onClick={() => toggleHistory(!showHistory)}><History size={15} />图片历史</button></div> : null}
        <div className="tools-dual-body" data-history={showHistory}>
            <div className="tools-dual-main">
                <div className="tools-dual-layout">
                    <div className="tools-dual-inputs" role="group" aria-label="双图输入">
                        {orderedSlots.map((kind) => {
                            const input = kind === "white" ? whiteInput : resolvedBlack;
                            const load = kind === "white" ? white : black;
                            const dimensions = load?.image && imageSize(load.image);
                            return <section className="tools-dual-slot" key={kind} aria-label={dualInputLabels[kind]}
                                onDragOver={(event) => event.preventDefault()}
                                onDrop={(event) => {
                                    event.preventDefault();
                                    const file = event.dataTransfer.files[0];
                                    if (file) upload(kind, file);
                                }}>
                                <div className="tools-dual-row">
                                    <strong>{dualInputLabels[kind]}</strong>
                                    <div className="tools-dual-small-actions">
                                        <button type="button" className="tools-dual-icon" aria-label={`从历史选择${dualInputLabels[kind]}`} disabled={busy}
                                            onClick={() => { setSlot(kind); toggleHistory(true); }}><History size={14} /></button>
                                        {input ? <button type="button" className="tools-dual-icon" aria-label={`移除${dualInputLabels[kind]}`} disabled={busy}
                                            onClick={() => setSlotInput(kind, null)}><X size={14} /></button> : null}
                                    </div>
                                </div>
                                <button type="button" className="tools-dual-upload" data-loaded={Boolean(load?.url)} disabled={busy}
                                    aria-label={`上传或替换${dualInputLabels[kind]}`} onClick={() => inputRefs.current[kind]?.click()}>
                                    {load?.url ? <img src={load.url} alt={dualInputLabels[kind]} /> : <>
                                        <ImagePlus size={21} aria-hidden="true" />
                                        <span>{input && !load?.error ? "正在读取图片…" : "点击或拖入图片"}</span>
                                    </>}
                                </button>
                                <div className="tools-dual-file-name" title={input?.name}>
                                    {input?.name || "PNG / JPEG / WebP"}
                                </div>
                                {dimensions ? <small className="tools-dual-file-dimensions">{dimensions.width} × {dimensions.height}</small> : null}
                                <input hidden type="file" accept="image/*" aria-label={`上传${dualInputLabels[kind]}片文件`}
                                    ref={(node) => { inputRefs.current[kind] = node; }}
                                    onChange={(event) => {
                                        const file = event.target.files?.[0];
                                        if (file) upload(kind, file);
                                        event.target.value = "";
                                    }} />
                            </section>;
                        })}
                        <div className="tools-dual-row tools-dual-pair">
                            <span>{white?.image && black?.image && !dimensionsError ? "双图尺寸一致" : "需要同尺寸、同构图"}</span>
                            <button type="button" className="tools-dual-button" disabled={busy || !whiteInput && !resolvedBlack}
                                onClick={() => {
                                    setWhiteInput(resolvedBlack);
                                    setBlackInput(whiteInput);
                                    onClearResult?.();
                                    setInputError("");
                                    setMaskState(undefined);
                                }}><ArrowLeftRight size={14} />交换</button>
                        </div>
                        {processing && onCancelProcessing ? <button type="button" className="tools-dual-button tools-dual-run" onClick={onCancelProcessing}><Square size={14} />停止处理</button> :
                            <button type="button" className="tools-dual-button tools-dual-run tools-dual-primary" disabled={busy || !black?.image || !white?.image || Boolean(dimensionsError)}
                                onClick={process}>
                                {processing ? <LoaderCircle className="tools-dual-spin" size={16} /> : <WandSparkles size={16} />}
                                {processing ? "正在处理…" : result ? "重新抠图" : "开始抠图"}
                            </button>}
                        <details className="tools-dual-options">
                            <summary>边缘调节</summary>
                            <label><input type="checkbox" checked={removeHaze} disabled={busy} onChange={(event) => setRemoveHaze(event.target.checked)} />清除淡雾</label>
                            <p>会同时移除很弱的光晕。</p>
                            {removeHaze ? <>
                                <label className="tools-dual-row" htmlFor="tools-dual-haze-threshold">清理阈值<output>{(threshold / 255 * 100).toFixed(1)}%</output></label>
                                <input id="tools-dual-haze-threshold" type="range" min={1} max={25} step={1} value={threshold}
                                    disabled={busy} onChange={(event) => setThreshold(Number(event.target.value))} />
                            </> : null}
                            <label><input type="checkbox" checked={correctBackground} disabled={busy} onChange={(event) => setCorrectBackground(event.target.checked)} />偏灰底色校正</label>
                            <p>适合背景偏灰的双图。主体贴边时建议关闭。</p>
                            {generated && <p>调整参数后需重新抠图。</p>}
                        </details>
                    </div>
                    <DualBackgroundPreview image={preview} tab={tab} onTab={setTab} processing={processing} />
                </div>
                <div className="tools-dual-footer">
                    <span>{generated?.image ? `${generated.image.naturalWidth} × ${generated.image.naturalHeight} · ` : ""}原尺寸透明 PNG · 本地计算</span>
                    <div className="tools-dual-footer-actions">
                        {resultActions || <button type="button" disabled className="tools-dual-button"><Send size={15} />发送到画布</button>}
                        {generated?.url && result && !busy ?
                            <a className="tools-dual-button" href={generated.url} download={result.file.name}><Download size={15} />导出透明 PNG</a> :
                            <button type="button" disabled className="tools-dual-button"><Download size={15} />导出透明 PNG</button>}
                    </div>
                </div>
                {errors ? <p className="tools-dual-error tools-error" role="alert">{errors}</p> : null}
            </div>
            {showHistory ? <DualBackgroundHistory slot={slot} disabled={busy} onSlot={setSlot} onClose={() => toggleHistory(false)}
                onSelect={(kind, image) => { setSlotInput(kind, image); toggleHistory(false); }} /> : null}
        </div>
    </section>;
}
