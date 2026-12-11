import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Button, Checkbox, InputNumber, Select } from "antd";
import { ArrowLeft, ArrowUpRight, Crop, Download, Film, FolderOpen, Grid2X2, History, ImagePlus, Maximize2, Music2, Save, ScanLine, Upload, Wrench, X } from "lucide-react";
import { Link, useNavigate } from "react-router";

import { AssetLibraryPickerModal } from "@/components/assets/asset-library-picker-modal";
import { CanvasImageCropEditor } from "@/components/canvas/canvas-node-crop-dialog";
import { PageHeader } from "@/components/layout/workspace-page";
import { AppModal } from "@/components/ui/product/app-modal";
import { ASSET_CATEGORY_LABELS } from "@/lib/asset-category";
import { CANVAS_GRID_SPLIT_MAX, isValidGridSplit } from "@/lib/canvas/canvas-grid-split";
import { MAX_UPSCALE_LONG_EDGE, resolveUpscaleSize } from "@/lib/canvas/canvas-image-data";
import { parseSrt } from "@/lib/timeline/srt-parser";
import { formatVideoFrameTime } from "@/lib/canvas/canvas-video-frame";
import { scopedStorageKey } from "@/lib/user-scope";
import { ownedResourceStorageKey, resourceIdFromStorageKey, resourceStorageKey } from "@/services/api/resources";
import { acquireCanvasVideoSource } from "@/services/canvas-video-source";
import { resolveMediaUrl } from "@/services/file-storage";
import { resolveImageUrl } from "@/services/image-storage";
import { createLocalCanvasProject } from "@/services/local-workspace-repository";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useAssetStore, type Asset } from "@/stores/use-asset-store";
import { ToolDualBackground } from "./tool-dual-background";
import { ToolFileConversion } from "./tool-file-conversion";
import { ToolImageAi } from "./tool-image-ai";
import { imageResultsFromTask } from "./tool-image-ai-runtime";
import { ToolImageTile } from "./tool-image-tile";
import { ToolLocalModelButton } from "./tool-local-model-button";
import { ToolSubtitleAi } from "./tool-subtitle-ai";
import { subtitleResultFromTask } from "./tool-subtitle-run";
import { ToolUpscaleAi, upscaleResultFromTask } from "./tool-upscale-ai";
import { ToolTextureEnhance } from "./tool-texture-enhance";
import { readToolTaskReceipts, readToolTaskResult, rememberToolTask, ToolTaskHistory, type ToolTaskReceipt } from "./tool-task-history";
import { ToolVideoFrames } from "./tool-video-frames";
import type { AiToolControlsProps, AiToolKind, AiToolResult, AiToolRunContext, ToolSource } from "./tools-ai-contract";
import { createToolResultSaver, toolCanvasResultPath } from "./tools-delivery";
import { runMediaTool, type ToolKind, type ToolOptions } from "./tools-media";

const defaults: ToolOptions = { crop: { x: 0, y: 0, width: 1, height: 1 }, longEdge: 1920, rows: 2, columns: 2, seconds: 0 };
const newCanvas = "__new_tools_canvas__";
const inputMedia = {
    image: { label: "图片", accept: "image/*", extensions: /\.(png|jpe?g|webp|gif|bmp|svg|avif|heic|heif)$/i },
    video: { label: "视频", accept: "video/*,.mkv,.avi,.mov,.m4v", extensions: /\.(mp4|m4v|mov|webm|mkv|avi)$/i },
    audio: { label: "音频", accept: "audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg,.opus", extensions: /\.(mp3|wav|m4a|aac|flac|ogg|oga|opus|aiff?)$/i },
};
const readAiResults = {
    "instruction-edit": imageResultsFromTask,
    "product-composite": imageResultsFromTask,
    "mask-edit": imageResultsFromTask,
    "ai-upscale": upscaleResultFromTask,
    transcription: subtitleResultFromTask,
};

type WorkbenchTool = ToolKind | AiToolKind | "image-tile" | "dual-background-cutout" | "texture-enhance" | "file-conversion";

function isAiTool(tool: WorkbenchTool): tool is AiToolKind {
    return Object.hasOwn(readAiResults, tool);
}

function isSupportedAsset(asset: Asset, kinds: readonly ToolSource["kind"][]): asset is Extract<Asset, { kind: ToolSource["kind"] }> {
    return (asset.kind === "image" || asset.kind === "video" || asset.kind === "audio") && kinds.includes(asset.kind);
}

function useResultUrl(file: File) {
    const [url, setUrl] = useState("");
    useEffect(() => {
        const preview = URL.createObjectURL(file);
        setUrl(preview);
        return () => URL.revokeObjectURL(preview);
    }, [file]);
    return url;
}

function TileDownload({ file }: { file: File }) {
    const url = useResultUrl(file);
    return url ? <a href={url} download={file.name} className="tools-result-download"><Download size={16} aria-hidden="true" />下载 PNG</a> : null;
}

function ResultCard({ result }: { result: AiToolResult }) {
    const url = useResultUrl(result.file);
    const [previewOpen, setPreviewOpen] = useState(false);
    const [text, setText] = useState("");
    useEffect(() => {
        if (result.kind !== "text") return;
        let current = true;
        void result.file.text().then(
            (content) => { if (current) setText(content); },
            () => { if (current) setText("无法预览字幕，请下载 SRT 查看。"); },
        );
        return () => { current = false; };
    }, [result.file, result.kind]);
    const subtitles = useMemo(() => result.kind === "text" ? parseSrt(text) : [], [result.kind, text]);

    return <article className={`tools-result-card${result.kind === "text" ? " tools-result-card-text" : ""}`}>
        {result.kind === "image" && url ? <button type="button" className="tools-result-image-preview"
            aria-label={`放大预览 ${result.file.name}`} onClick={() => setPreviewOpen(true)}>
            <img src={url} alt={result.file.name} />
            <Maximize2 size={16} className="tools-result-enlarge" aria-hidden="true" />
        </button> : null}
        {result.kind === "video" && url ? <video src={url} controls playsInline preload="metadata" aria-label={result.file.name} /> : null}
        {result.kind === "audio" && url ? <audio src={url} controls preload="metadata" aria-label={result.file.name} /> : null}
        {result.kind === "text" ? <div className="tools-subtitle-preview" aria-label="字幕预览" tabIndex={0}>
            {subtitles.length ? <ol>{subtitles.map(({ index, startMs, endMs, text }) => <li key={index}>
                <span>{formatVideoFrameTime(startMs)}–{formatVideoFrameTime(endMs)}</span>
                <p>{text}</p>
            </li>)}</ol> : <pre>{text}</pre>}
        </div> : null}
        <div className="tools-result-caption">
            <span title={result.file.name}>{result.file.name}</span>
            {url ? <a href={url} download={result.file.name} aria-label={`下载 ${result.file.name}`}><Download aria-hidden="true" />下载</a> : null}
        </div>
        {previewOpen ? <AppModal open centered footer={null} title={result.file.name} width={1040} onCancel={() => setPreviewOpen(false)}>
            <img className="tools-enlarged-result" src={url} alt={result.file.name} />
        </AppModal> : null}
    </article>;
}

export function ToolWorkbench({ tool, title, description, onBack, mediaKinds, initialSource, originCanvasId, sourceNodeId }: {
    tool: WorkbenchTool;
    title: string;
    description: string;
    onBack: () => void;
    mediaKinds: readonly ToolSource["kind"][];
    initialSource?: ToolSource;
    originCanvasId?: string;
    sourceNodeId?: string;
}) {
    const ai = isAiTool(tool);
    const navigate = useNavigate();
    const projects = useCanvasStore((state) => state.projects);
    const assets = useAssetStore((state) => state.assets);
    const pickerItems = useMemo(() => assets.filter((asset) => isSupportedAsset(asset, mediaKinds)).map((asset) => ({
        id: asset.id,
        title: asset.title,
        category: asset.category || "other",
        kindLabel: inputMedia[asset.kind].label,
        mediaKind: asset.kind,
        asset,
    })), [assets, mediaKinds]);
    const uploadRef = useRef<HTMLInputElement>(null);
    const localFileUrl = useRef("");
    const inFlight = useRef(false);
    const mounted = useRef(true);
    const observation = useRef<AbortController | null>(null);
    const historyKey = scopedStorageKey(`beeftv:tools:history:${tool}`);
    const [source, setSource] = useState(initialSource);
    const [inputPreview, setInputPreview] = useState("");
    const [previewError, setPreviewError] = useState("");
    const [imageSize, setImageSize] = useState<{ width: number; height: number }>();
    const [videoDuration, setVideoDuration] = useState(0);
    const [cropOpen, setCropOpen] = useState(false);
    const [pickerOpen, setPickerOpen] = useState(false);
    const [deliveryOpen, setDeliveryOpen] = useState(false);
    const [historyOpen, setHistoryOpen] = useState(false);
    const [target, setTarget] = useState(originCanvasId || "");
    const [options, setOptions] = useState(defaults);
    const [results, setResults] = useState<AiToolResult[]>([]);
    const [receipts, setReceipts] = useState(() => ai ? readToolTaskReceipts(historyKey) : []);
    const [saver] = useState(createToolResultSaver);
    const [busy, setBusy] = useState(false);
    const [activity, setActivity] = useState("");
    const [error, setError] = useState("");
    const [saved, setSaved] = useState(false);
    const resultPanel = useRef<HTMLElement>(null);

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            observation.current?.abort();
            if (localFileUrl.current) URL.revokeObjectURL(localFileUrl.current);
        };
    }, []);

    useEffect(() => {
        setInputPreview("");
        setPreviewError("");
        setImageSize(undefined);
        setVideoDuration(0);
        if (!source) return;
        const controller = new AbortController();
        let release: (() => void) | undefined;
        const key = source.resourceId ? resourceStorageKey(source.resourceId) : undefined;
        const resolveUrl = source.kind === "image" ? resolveImageUrl : resolveMediaUrl;
        const read = source.kind === "video"
            ? acquireCanvasVideoSource(key, source.url, controller.signal)
            : resolveUrl(key, source.url, { renderable: true }).then((url) => ({ url, release: undefined }));
        void read.then((media) => {
            if (controller.signal.aborted) { media.release?.(); return; }
            release = media.release;
            if (!media.url) { setPreviewError("无法读取所选素材，请重新选取。"); return; }
            setInputPreview(media.url);
        }).catch((cause: unknown) => {
            if (!controller.signal.aborted) setPreviewError(cause instanceof Error ? cause.message : "素材预览失败");
        });
        return () => { controller.abort(); release?.(); };
    }, [source]);

    const changeSource = (next: ToolSource | undefined, ownedUrl = "") => {
        if (inFlight.current) { if (ownedUrl) URL.revokeObjectURL(ownedUrl); return; }
        if (localFileUrl.current) URL.revokeObjectURL(localFileUrl.current);
        localFileUrl.current = ownedUrl;
        setInputPreview("");
        setPreviewError("");
        setSource(next);
        setCropOpen(false);
        setOptions((previous) => ({ ...previous, seconds: 0 }));
        setResults([]);
        setSaved(false);
        setError("");
        setActivity("");
    };

    const mediaLabel = mediaKinds.map((kind) => inputMedia[kind].label).join("或");
    const chooseFile = (file: File) => {
        const kind = mediaKinds.find((value) => file.type.startsWith(`${value}/`))
            ?? mediaKinds.find((value) => inputMedia[value].extensions.test(file.name));
        if (!kind) {
            setError(`请选择${mediaLabel}文件。`);
            return;
        }
        const url = URL.createObjectURL(file);
        changeSource({ url, kind, name: file.name, file }, url);
    };

    const perform = async (label: string, action: () => Promise<void>) => {
        if (inFlight.current) return;
        inFlight.current = true;
        setBusy(true);
        setError("");
        setActivity(label);
        try {
            await action();
        } catch (cause) {
            if (mounted.current && !(cause instanceof Error && cause.name === "AbortError")) {
                setError(cause instanceof Error ? cause.message : "操作失败，请重试。");
            }
        } finally {
            inFlight.current = false;
            if (mounted.current) { setActivity(""); setBusy(false); }
        }
    };

    const run = async (settings: ToolOptions, durationMs?: number) => {
        if (isAiTool(tool) || tool === "image-tile" || tool === "dual-background-cutout" || tool === "texture-enhance" || tool === "file-conversion" || !source) return;
        const { kind } = source;
        if (kind === "audio") return;
        setCropOpen(false);
        await perform("正在处理素材…", async () => {
            const next = await runMediaTool(tool, {
                ...source,
                kind,
                width: imageSize?.width ?? source.width,
                height: imageSize?.height ?? source.height,
                durationMs: durationMs ?? (videoDuration ? videoDuration * 1000 : source.durationMs),
            }, settings, (message) => { if (mounted.current) setActivity(message); });
            if (mounted.current) {
                setResults(next);
                setSaved(false);
            }
        });
    };

    const runAi = (label: string, action: (context: AiToolRunContext) => Promise<AiToolResult[]>) => {
        void perform(label, async () => {
            const controller = new AbortController();
            observation.current = controller;
            const report = (message: string) => { if (!controller.signal.aborted) setActivity(message); };
            let taskId: string | undefined;
            try {
                const next = await action({
                    signal: controller.signal,
                    report,
                    trackTask: (id) => {
                        taskId = id;
                        const history = rememberToolTask(historyKey, { id, sourceName: source?.name, createdAt: new Date().toISOString() });
                        if (mounted.current) setReceipts(history);
                    },
                });
                if (controller.signal.aborted) return;
                if (!next.length) throw new Error("原任务没有可预览的结果。");
                setResults(next.map((result) => ({ ...result, taskId: result.taskId ?? taskId })));
                setSaved(false);
            } finally {
                if (observation.current === controller) observation.current = null;
            }
        });
    };

    const restore = (receipt: ToolTaskReceipt) => {
        if (!isAiTool(tool)) return;
        setHistoryOpen(false);
        runAi("正在读取原任务…", async ({ signal, report }) => {
            const task = await readToolTaskResult(receipt.id, signal, report);
            const results = await readAiResults[tool](task, signal, receipt.sourceName);
            return results.map((result) => ({ ...result, taskId: task.id }));
        });
    };

    const saveResults = async () => {
        const ids: string[] = [];
        for (let index = 0; index < results.length; index += 1) {
            if (mounted.current) setActivity(`正在存入素材库 ${index + 1}/${results.length}`);
            ids.push(await saver.save(results[index]));
        }
        if (mounted.current) setSaved(true);
        return ids;
    };

    const deliver = () => perform("正在准备发送…", async () => {
        if (!target) throw new Error("请选择目标画布。");
        const ids = await saveResults();
        if (!mounted.current) return;
        let canvasId = target;
        if (target === newCanvas) {
            canvasId = (await createLocalCanvasProject("工具结果")).id;
            if (mounted.current) setTarget(canvasId);
        } else if (!useCanvasStore.getState().projects.some((project) => project.id === target)) {
            throw new Error("目标画布已不可用，请重新选择。");
        }
        if (mounted.current) navigate(toolCanvasResultPath(canvasId, ids), { replace: true });
    });

    const setNumber = (key: "rows" | "columns" | "longEdge", value: number | null) => {
        setOptions((previous) => ({ ...previous, [key]: value ?? Number.NaN }));
    };
    const ratio = imageSize ? imageSize.width / imageSize.height : 1;
    const hasSource = Boolean(source && inputPreview);
    const selectedSource = useMemo(() => source && ({
        ...source,
        width: imageSize?.width ?? source.width,
        height: imageSize?.height ?? source.height,
        durationMs: videoDuration ? videoDuration * 1000 : source.durationMs,
    }), [source, imageSize, videoDuration]);
    const aiControls: AiToolControlsProps = {
        source: selectedSource,
        previewUrl: inputPreview,
        originCanvasId,
        sourceNodeId: source === initialSource ? sourceNodeId : undefined,
        busy,
        run: (action) => runAi("正在准备模型任务…", action),
    };
    const canCrop = hasSource && Boolean(imageSize);
    const resizeInvalid = tool === "image-resize" && (!Number.isInteger(options.longEdge) || options.longEdge < 1 || options.longEdge > MAX_UPSCALE_LONG_EDGE);
    const gridInvalid = tool === "image-grid" && (![options.rows, options.columns].every((value) => Number.isInteger(value) && value >= 1 && value <= CANVAS_GRID_SPLIT_MAX) || !isValidGridSplit(options));
    const canvasOptions = [
        ...[...projects].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((project) => ({
            value: project.id,
            label: [project.title, project.canvasTitle].filter(Boolean).join(" · ") + (project.id === originCanvasId ? "（原画布）" : ""),
        })),
        { value: newCanvas, label: "新建画布" },
    ];

    const sourceControls = <div className="tools-action-row">
        <Button icon={<Upload size={16} />} disabled={busy} onClick={() => uploadRef.current?.click()}>本地上传</Button>
        <Button icon={<FolderOpen size={16} />} disabled={busy} onClick={() => setPickerOpen(true)}>从素材库选取</Button>
    </div>;
    const sourcePreview = (
        <div className={`tools-source-view${cropOpen ? " is-cropping" : ""}`} onDragOver={(event) => { if (!busy) event.preventDefault(); }} onDrop={(event) => {
            event.preventDefault();
            const file = event.dataTransfer.files[0];
            if (file && !busy) chooseFile(file);
        }}>
            {source?.kind === "image" && inputPreview ? <div className="tools-original-image" style={imageSize ? { "--tools-image-ratio": ratio } as CSSProperties : undefined}>
                <img src={inputPreview} alt="原图预览" onLoad={(event) => setImageSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} onError={() => setPreviewError("无法预览此图片。")} />
                {tool === "image-grid" && !gridInvalid ? <div className="tools-grid-overlay" style={{
                    gridTemplateColumns: `repeat(${options.columns}, 1fr)`,
                    gridTemplateRows: `repeat(${options.rows}, 1fr)`,
                }} aria-hidden="true">{Array.from({ length: options.rows * options.columns }, (_, index) => <span key={index}>{index + 1}</span>)}</div> : null}
                {cropOpen && imageSize ? <CanvasImageCropEditor imageUrl={inputPreview} imageDimensions={imageSize} onCancel={() => setCropOpen(false)} onConfirm={(crop) => run({ ...options, crop })} /> : null}
            </div> : null}
            {source?.kind === "video" && inputPreview ? <video key={inputPreview} src={inputPreview} controls playsInline preload="metadata" aria-label="原视频预览" onLoadedMetadata={(event) => {
                const { duration } = event.currentTarget;
                if (Number.isFinite(duration)) setVideoDuration(duration);
            }} onError={() => setPreviewError("无法预览此视频，可以尝试处理或另选素材。")} /> : null}
            {source?.kind === "audio" && inputPreview ? <audio key={inputPreview} src={inputPreview} controls preload="metadata" aria-label="原音频预览" onLoadedMetadata={(event) => {
                const { duration } = event.currentTarget;
                if (Number.isFinite(duration)) setVideoDuration(duration);
            }} onError={() => setPreviewError("无法预览此音频，可以尝试转写或另选素材。")} /> : null}
            {previewError ? <span className="tools-error" role="alert">{previewError}</span> : source && !inputPreview ? <span role="status">正在读取素材预览…</span> : null}
            {!source ? <div className="tools-stage-intake">
                <button className="tools-drop-button" type="button" onClick={() => uploadRef.current?.click()}>
                    <ImagePlus aria-hidden="true" /><strong>拖入或上传{mediaLabel}</strong>
                </button>
                <Button type="text" icon={<FolderOpen size={16} />} onClick={() => setPickerOpen(true)}>从素材库选取</Button>
            </div> : null}
        </div>
    );
    const imageDimensions = imageSize ?? (source?.width && source.height ? { width: source.width, height: source.height } : undefined);
    const outputDimensions = imageDimensions && !resizeInvalid ? resolveUpscaleSize(imageDimensions.width, imageDimensions.height, options.longEdge) : undefined;
    const formatSize = (size: { width: number; height: number }) => `${size.width} × ${size.height} px`;
    const separatedOutputs = options.separatedOutputs ?? ["video", "audio"];
    const imageOperation = tool === "image-crop" || tool === "image-grid" || tool === "image-resize";
    const onBrowseSource = () => setPickerOpen(true);
    const inlineResult = tool === "image-tile" || tool === "dual-background-cutout" || tool === "texture-enhance" || tool === "file-conversion";
    const resultActions = results.length ? <div className="tools-action-row">
        <Button icon={<Save size={16} />} disabled={busy || saved} onClick={() => void perform("正在存入素材库…", async () => { await saveResults(); })}>{saved ? "已存到素材库" : "存到素材库"}</Button>
        {tool === "image-tile" ? <TileDownload file={results[0].file} /> : null}
        <Button type={tool === "image-tile" ? "default" : "primary"} icon={<ArrowUpRight size={16} />} disabled={busy} onClick={() => setDeliveryOpen(true)}>发到画布</Button>
    </div> : null;
    const hasHeaderActions = Boolean(originCanvasId || results.length || ai || tool === "dual-background-cutout");

    return <>
        <nav aria-label="画布与工具" className="tools-detail-tabs">
            <Link to={originCanvasId ? `/canvas/${encodeURIComponent(originCanvasId)}` : "/"}><Grid2X2 size={15} />画布</Link>
            <span aria-current="page"><Wrench size={15} />{title}
                <button type="button" aria-label={`关闭 ${title}`} onClick={onBack}><X size={14} /></button>
            </span>
            <ToolLocalModelButton toolId={tool} />
        </nav>
        <PageHeader title={title} description={description} leading={<Button type="text" icon={<ArrowLeft size={16} />} onClick={onBack}>工具</Button>}
            actions={hasHeaderActions ? <>
                {originCanvasId ? <Link className="tools-return-link" to={`/canvas/${encodeURIComponent(originCanvasId)}`}>返回原画布</Link> : null}
                {results.length && tool !== "dual-background-cutout" && tool !== "file-conversion" ? <Button size="small" onClick={() => {
                    resultPanel.current?.scrollIntoView({ block: "start" });
                    resultPanel.current?.focus({ preventScroll: true });
                }}>查看结果</Button> : null}
                {ai || tool === "dual-background-cutout" ? <Button size="small" icon={<History size={16} />} aria-haspopup="dialog"
                    onClick={() => setHistoryOpen(true)}>{tool === "dual-background-cutout" ? "图片历史" : "生成历史"}</Button> : null}
            </> : undefined} />
        <input ref={uploadRef} type="file" accept={mediaKinds.map((kind) => inputMedia[kind].accept).join(",")} aria-label="上传工具素材" hidden onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) chooseFile(file);
            event.target.value = "";
        }} />
        <div className="tools-workbench">
            {tool === "texture-enhance" ? <ToolTextureEnhance {...aiControls} previewError={previewError} sourceControls={sourceControls} onBrowseSource={onBrowseSource}
                onChooseFile={chooseFile} result={results[0]} resultActions={resultActions}
                run={(action) => runAi("正在生成质感增强结果…", action)} /> : null}
            {tool === "file-conversion" ? <ToolFileConversion {...aiControls} sourceControls={sourceControls} onBrowseSource={onBrowseSource}
                onChooseFile={chooseFile} resultActions={resultActions} run={(action) => runAi("正在转换图片…", action)} /> : null}
            {tool === "instruction-edit" || tool === "product-composite" ? <ToolImageAi {...aiControls} product={tool === "product-composite"} masked={false} previewError={previewError}
                sourceControls={sourceControls} onBrowseSource={onBrowseSource} onChooseFile={chooseFile} onClearSource={() => changeSource(undefined)} /> : null}
            {tool === "image-tile" ? <ToolImageTile {...aiControls} previewError={previewError} sourceControls={sourceControls} onChooseFile={chooseFile}
                onBrowseSource={onBrowseSource} resultActions={resultActions}
                run={(action) => runAi("正在导出平铺图片…", action)} /> : null}
            {tool === "dual-background-cutout" ? <ToolDualBackground {...aiControls} previewError={previewError} sourceControls={sourceControls} onChooseFile={chooseFile}
                onBrowseSource={onBrowseSource} result={results[0]} resultActions={resultActions}
                historyOpen={historyOpen} onHistoryOpenChange={setHistoryOpen}
                onClearResult={() => { setResults([]); setSaved(false); }} onCancelProcessing={() => observation.current?.abort()}
                run={(action) => runAi("正在还原透明边缘…", action)} /> : null}
            {tool === "video-frame" ? <ToolVideoFrames key={source?.url} previewUrl={inputPreview} sourceName={source?.name} previewError={previewError}
                busy={busy} sourceControls={sourceControls} onDropFile={chooseFile}
                onCapture={(frameTimesMs, durationMs) => { void run({ ...options, frameTimesMs }, durationMs); }} /> : null}

            {imageOperation || tool === "video-separate" || tool === "transcription" ? <section className={`tools-stage tools-stage-${tool}`} aria-label="素材工作台">
                {source ? <div className="tools-frame-heading"><strong>{source.name}</strong>{sourceControls}</div> : null}
                {tool === "image-crop" ? <div className="tools-editor-bar">
                    <span>{imageDimensions ? formatSize(imageDimensions) : "拖入图片后框选保留区域"}</span>
                    <Button type="primary" icon={<Crop size={16} />} disabled={!canCrop || cropOpen || busy} onClick={() => setCropOpen(true)}>框选并裁切</Button>
                </div> : null}
                {sourcePreview}
                {tool === "image-resize" ? <div className="tools-editor-bar tools-resize-bar" aria-label="输出尺寸">
                    <div><small>原图</small><strong>{imageDimensions ? formatSize(imageDimensions) : "—"}</strong></div>
                    <ArrowUpRight size={16} aria-hidden="true" />
                    <div><small>等比例输出</small><strong>{outputDimensions ? formatSize(outputDimensions) : "—"}</strong></div>
                    <label className="tools-inline-field">长边
                        <InputNumber min={1} max={MAX_UPSCALE_LONG_EDGE} precision={0} value={Number.isFinite(options.longEdge) ? options.longEdge : null} onChange={(value) => setNumber("longEdge", value)} aria-label="长边像素" disabled={busy} />
                    </label>
                    <Button type="primary" icon={<ScanLine size={16} />} disabled={!source || resizeInvalid || busy} onClick={() => void run(options)}>输出新尺寸</Button>
                </div> : null}
                {tool === "image-grid" ? <div className="tools-editor-bar" aria-label="切分网格">
                    <label className="tools-inline-field">行数 <InputNumber aria-label="行数" min={1} max={CANVAS_GRID_SPLIT_MAX} precision={0} value={Number.isFinite(options.rows) ? options.rows : null} onChange={(value) => setNumber("rows", value)} disabled={busy} /></label>
                    <label className="tools-inline-field">列数 <InputNumber aria-label="列数" min={1} max={CANVAS_GRID_SPLIT_MAX} precision={0} value={Number.isFinite(options.columns) ? options.columns : null} onChange={(value) => setNumber("columns", value)} disabled={busy} /></label>
                    <span>{gridInvalid ? "至少切出两格" : `将输出 ${options.rows * options.columns} 张图片`}</span>
                    <Button type="primary" icon={<Grid2X2 size={16} />} disabled={!source || gridInvalid || busy} onClick={() => void run(options)}>切分并预览</Button>
                </div> : null}
                {tool === "video-separate" ? <div className="tools-track-options">
                    <Checkbox.Group value={separatedOutputs} disabled={busy} onChange={(values) => setOptions((previous) => ({ ...previous, separatedOutputs: values as ToolOptions["separatedOutputs"] }))}>
                        <Checkbox value="audio"><Music2 size={18} /><span><strong>独立音轨</strong><small>保留源视频的声音</small></span></Checkbox>
                        <Checkbox value="video"><Film size={18} /><span><strong>无声视频</strong><small>保留画面，移除音轨</small></span></Checkbox>
                    </Checkbox.Group>
                    <Button type="primary" disabled={!source || !separatedOutputs.length || busy} onClick={() => void run(options)}>分离所选输出</Button>
                </div> : null}
                {tool === "transcription" ? <div className="tools-transcription-bar" aria-label="转写设置">
                    <ToolSubtitleAi {...aiControls} />
                </div> : null}
            </section> : null}

            {tool === "mask-edit" || tool === "ai-upscale" ? <div className={`tools-ai-editor tools-ai-editor-${tool}`}>
                <section className="tools-stage" aria-label="原始素材">
                    {source ? <div className="tools-frame-heading"><strong>{source.name}</strong>{sourceControls}</div> : null}
                    {sourcePreview}
                </section>
                <section className="tools-workbench-panel tools-settings-panel" aria-label={tool === "mask-edit" ? "蒙版与修改指令" : "超分参数与费用"}>
                    <h2>{tool === "mask-edit" ? "蒙版与修改指令" : "超分参数与费用"}</h2>
                    {tool === "mask-edit" ? <ToolImageAi {...aiControls} masked /> : <ToolUpscaleAi {...aiControls} resultTaskId={results[0]?.taskId} />}
                </section>
            </div> : null}
            {activity || error ? <div className="tools-status-line">
                {activity ? <p className="tools-operation-status" role="status">{activity}</p> : null}
                {error ? <p className="tools-error" role="alert">{error}</p> : null}
            </div> : null}

            {results.length && tool !== "dual-background-cutout" && tool !== "file-conversion" ? <section ref={resultPanel} tabIndex={-1} className="tools-workbench-panel tools-results-panel" aria-label="处理结果">
                <header className="tools-panel-header">
                    <h2>{tool === "transcription" ? "字幕稿" : tool === "video-frame" ? "截帧结果" : "结果"} <span>{results.length}</span></h2>
                    {inlineResult ? null : resultActions}
                </header>
                <div className={`tools-result-grid${results.length === 1 ? " is-single" : ""}`}>{results.map((result, index) => <ResultCard key={index} result={result} />)}</div>
            </section> : null}
        </div>
        {ai ? <ToolTaskHistory open={historyOpen} receipts={receipts} busy={busy} onClose={() => setHistoryOpen(false)} onSelect={restore} /> : null}

        {pickerOpen ? <AssetLibraryPickerModal remoteLibrary remoteKind={mediaKinds.length === 1 ? mediaKinds[0] : undefined} mediaKinds={[...mediaKinds]} open items={pickerItems}
            categoryLabels={ASSET_CATEGORY_LABELS} title="选择素材" multiple={false} onClose={() => setPickerOpen(false)}
            onConfirm={async (_ids, [item]) => {
                const asset = item?.asset;
                if (!asset || !isSupportedAsset(asset, mediaKinds)) throw new Error("请选择适用于当前工具的素材。");
                const fallback = asset.kind === "image" ? asset.data.dataUrl : asset.data.url;
                const key = ownedResourceStorageKey(asset.data.storageKey, fallback);
                const resourceId = resourceIdFromStorageKey(key);
                const url = asset.kind === "image" ? await resolveImageUrl(key, fallback) : await resolveMediaUrl(key, fallback);
                if (!url) throw new Error("所选素材没有可读取的文件。");
                changeSource({
                    kind: asset.kind,
                    name: asset.title,
                    url,
                    resourceId,
                    width: asset.kind === "audio" ? undefined : asset.data.width,
                    height: asset.kind === "audio" ? undefined : asset.data.height,
                    durationMs: asset.kind === "image" ? undefined : asset.data.durationMs,
                });
                setPickerOpen(false);
            }} /> : null}

        <AppModal title="发到画布" open={deliveryOpen} onCancel={() => { if (!busy) setDeliveryOpen(false); }} onOk={() => void deliver()}
            okText="发送" cancelText="取消" confirmLoading={busy} okButtonProps={{ disabled: !target }} cancelButtonProps={{ disabled: busy }} closable={!busy} keyboard={!busy} mask={{ closable: !busy }}>
            <label className="tools-canvas-picker"><span>目标画布</span>
                <Select showSearch optionFilterProp="label" value={target || undefined} placeholder="选择画布" aria-label="目标画布" disabled={busy} options={canvasOptions} onChange={setTarget} />
            </label>
            {activity ? <p role="status">{activity}</p> : null}
            {error ? <p className="tools-error" role="alert">{error}</p> : null}
        </AppModal>
    </>;
}
