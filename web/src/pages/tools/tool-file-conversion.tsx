import { Button, InputNumber, Select } from "antd";
import { ArrowDown, ArrowUp, Download, FileImage, FileInput, FolderOpen, Plus, Upload, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { formatBytes } from "@/lib/image-utils";
import { videoFrameFetchCredentials } from "@/lib/canvas/canvas-video-frame";
import { getResourceBlob, resourceStorageKey } from "@/services/api/resources";
import {
    convertImageFile, imageConversionFormats, imageConversionName, inspectImageForConversion, type ImageConversionFormat,
} from "./file-conversion-image";
import type { AiToolControlsProps, ToolSource } from "./tools-ai-contract";
import "./tool-file-conversion.css";

type Candidate = { id: string; name: string; getBlob: (signal: AbortSignal) => Promise<Blob> };
type InputRow = {
    id: string;
    name: string;
    media?: { blob: Blob; width: number; height: number; preview: string };
    error?: string;
};
type ConvertedRow = Awaited<ReturnType<typeof convertImageFile>> & { id: string };

function conversionError(error: unknown) {
    return error instanceof Error ? error.message : "无法处理此文件。";
}

async function fetchOriginalImage(source: ToolSource, signal: AbortSignal) {
    if (source.file) return source.file;
    if (source.resourceId) {
        const original = await getResourceBlob(resourceStorageKey(source.resourceId), { signal });
        if (original?.size) return original;
        throw new Error("无法读取素材库原图。");
    }
    const reply = await fetch(source.url, { credentials: videoFrameFetchCredentials(source.url), signal });
    if (!reply.ok) throw new Error(`无法读取原图（HTTP ${reply.status}）。`);
    return reply.blob();
}

export function ToolFileConversion({ source, busy, sourceControls, onBrowseSource, resultActions, run }:
    AiToolControlsProps & {
        sourceControls: ReactNode;
        onBrowseSource?: () => void;
        onChooseFile: (file: File) => void;
        resultActions?: ReactNode;
    }) {
    const upload = useRef<HTMLInputElement>(null);
    const importer = useRef<AbortController>(null);
    const sequentialId = useRef(0);
    const [queue, setQueue] = useState<InputRow[]>([]);
    const [outputs, setOutputs] = useState<ConvertedRow[]>([]);
    const [activeId, setActiveId] = useState("");
    const [selectedUrl, setSelectedUrl] = useState<{ file: File; url: string }>();
    const [itemErrors, setItemErrors] = useState<Record<string, string>>({});
    const [format, setFormat] = useState<ImageConversionFormat>("png");
    const [quality, setQuality] = useState(85);
    const [width, setWidth] = useState(0);
    const [background, setBackground] = useState("#ffffff");

    const active = outputs.find((item) => item.id === activeId);
    const outputUrl = selectedUrl?.file === active?.file ? selectedUrl?.url : undefined;

    useEffect(() => {
        const controller = new AbortController();
        importer.current = controller;
        return () => controller.abort();
    }, []);

    const enqueue = useCallback((candidates: Candidate[], signal: AbortSignal) => {
        const ids = new Set(candidates.map(({ id }) => id));
        setQueue((current) => [...current.filter(({ id }) => !ids.has(id)), ...candidates.map(({ id, name }) => ({ id, name }))]);
        void (async () => {
            for (const candidate of candidates) {
                if (signal.aborted) return;
                const row = { id: candidate.id, name: candidate.name };
                try {
                    const blob = await candidate.getBlob(signal);
                    if (!blob.size) throw new Error("文件为空。");
                    const inspected = await inspectImageForConversion(blob, signal);
                    if (!signal.aborted) setQueue((previous) => previous.map((item) => item.id === row.id ? { ...row, media: { blob, ...inspected } } : item));
                } catch (error) {
                    if (!signal.aborted) setQueue((previous) => previous.map((item) => item.id === row.id ? { ...row, error: conversionError(error) } : item));
                }
            }
        })();
    }, []);

    useEffect(() => {
        if (source?.kind !== "image" || !importer.current) return;
        enqueue([{
            id: `source:${source.resourceId || source.url}`,
            name: source.name,
            getBlob: (signal) => fetchOriginalImage(source, signal),
        }], importer.current.signal);
    }, [enqueue, source]);

    useEffect(() => {
        if (!active?.file) return;
        const url = URL.createObjectURL(active.file);
        setSelectedUrl({ file: active.file, url });
        return () => URL.revokeObjectURL(url);
    }, [active?.file]);

    function addLocalFiles(files: readonly File[]) {
        if (!files.length || busy || !importer.current) return;
        enqueue(files.map((file) => ({
            id: `file:${++sequentialId.current}`,
            name: file.name,
            getBlob: async () => file,
        })), importer.current.signal);
    }

    function moveItem(index: number, delta: -1 | 1) {
        setQueue((previous) => {
            const target = index + delta;
            if (!previous[index] || !previous[target]) return previous;
            const next = [...previous];
            [next[index], next[target]] = [next[target], next[index]];
            return next;
        });
    }

    const importing = queue.some((row) => !row.error && !row.media);
    const available = queue.filter((row) => row.media);

    function convert() {
        if (busy || importing || !available.length) return;
        run(async ({ signal, report }) => {
            const results: ConvertedRow[] = [];
            const errors: Record<string, string> = {};
            const completedNames = new Set<string>();
            for (const row of available) {
                if (!row.media) continue;
                signal.throwIfAborted();
                report(`正在转换 ${row.name}（${results.length + Object.keys(errors).length + 1}/${available.length}）`);
                let filename = imageConversionName(row.name, format);
                for (let copy = 2; completedNames.has(filename); copy += 1) {
                    filename = imageConversionName(row.name, format, `-${copy}`);
                }
                try {
                    const output = await convertImageFile(row.media.blob, filename, { format, width, quality, background }, signal);
                    completedNames.add(filename);
                    results.push({ id: row.id, ...output });
                } catch (error) {
                    signal.throwIfAborted();
                    errors[row.id] = conversionError(error);
                }
            }
            signal.throwIfAborted();
            setOutputs(results);
            setActiveId(results[0]?.id ?? "");
            setItemErrors(errors);
            if (!results.length) throw new Error("这批图片没有转换成功，请查看文件旁的原因。");
            return results.map(({ file }) => ({ file, kind: "image" as const }));
        });
    }

    function clear() {
        setQueue([]);
        setItemErrors({});
    }

    return <section className="tools-file-conversion" aria-label="图片文件转换工作区"
        onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
        onDrop={(event) => { event.preventDefault(); addLocalFiles(Array.from(event.dataTransfer.files)); }}>
        <input ref={upload} type="file" accept="image/*" multiple hidden aria-label="选择要转换的图片"
            onChange={(event) => { addLocalFiles(Array.from(event.currentTarget.files || [])); event.currentTarget.value = ""; }} />
        <div className="tools-file-conversion-mode"><span>图片</span><small>本地处理</small></div>
        <div className="tools-file-conversion-body">
            <section className="tools-file-conversion-panel tools-file-conversion-inputs" aria-label="待处理文件">
                <header className="tools-file-conversion-head">
                    <h2>待处理文件 <small>{queue.length}</small></h2>
                    <Button aria-label="添加文件" icon={<Plus size={16} />} disabled={busy} onClick={() => upload.current?.click()} />
                </header>
                <div className="tools-file-conversion-list">
                    {queue.length ? <ul className="tools-file-conversion-rows">{queue.map((row, index) => <li key={row.id}>
                        <div className="tools-file-conversion-thumb">{row.media ? <img src={row.media.preview} alt="" /> : <FileImage size={16} aria-hidden="true" />}</div>
                        <div className="tools-file-conversion-facts">
                            <strong title={row.name}>{row.name}</strong>
                            {row.media ? <small>{row.media.width} × {row.media.height} px · {formatBytes(row.media.blob.size)}</small> : null}
                            {row.error || itemErrors[row.id] ? <small className="tools-error">{row.error || itemErrors[row.id]}</small> : !row.media ? <small>正在读取图片…</small> : null}
                        </div>
                        <div className="tools-file-conversion-order">
                            <Button type="text" size="small" aria-label={`上移 ${row.name}`} icon={<ArrowUp size={13} />} disabled={busy || index === 0} onClick={() => moveItem(index, -1)} />
                            <Button type="text" size="small" aria-label={`下移 ${row.name}`} icon={<ArrowDown size={13} />} disabled={busy || index === queue.length - 1} onClick={() => moveItem(index, 1)} />
                            <Button type="text" size="small" aria-label={`移除 ${row.name}`} icon={<X size={14} />} disabled={busy}
                                onClick={() => setQueue((previous) => previous.filter(({ id }) => id !== row.id))} />
                        </div>
                    </li>)}</ul> : <button className="tools-file-conversion-drop" type="button" disabled={busy} onClick={() => upload.current?.click()}>
                        <Upload size={28} strokeWidth={1.4} aria-hidden="true" />
                        <strong>拖入图片，或点击选择</strong><small>支持多选，可为一批图片统一转换格式</small>
                    </button>}
                </div>
                <div className="tools-file-conversion-input-actions">
                    {onBrowseSource ? <Button type="text" icon={<FolderOpen size={15} />} disabled={busy} onClick={onBrowseSource}>从素材库选取</Button> : sourceControls}
                    {queue.length ? <Button type="text" disabled={busy} onClick={clear}>清空列表</Button> : null}
                </div>
            </section>

            <section className="tools-file-conversion-panel tools-file-conversion-settings" aria-label="转换设置">
                <header className="tools-file-conversion-head"><h2>转换设置</h2></header>
                <div className="tools-file-conversion-fields">
                    <label><span>输出格式</span><Select aria-label="输出格式" value={format} disabled={busy} onChange={setFormat} virtual={false}
                        options={Object.entries(imageConversionFormats).map(([value, { label }]) => ({ value, label }))} /></label>
                    {format !== "png" ? <label><span>图片质量</span><InputNumber aria-label="图片质量" value={quality} min={1} max={100} precision={0} disabled={busy}
                        onChange={(value) => setQuality(value ?? 85)} /></label> : null}
                    <label><span>目标宽度（0 保留原尺寸）</span><InputNumber aria-label="目标宽度" value={width} min={0} max={16_384} precision={0} disabled={busy}
                        onChange={(value) => setWidth(value ?? 0)} /></label>
                    {format === "jpg" ? <label className="tools-file-conversion-color">
                        <span>透明区域底色</span><input type="color" aria-label="透明区域底色" disabled={busy} value={background} onChange={(event) => setBackground(event.currentTarget.value)} />
                    </label> : null}
                    <p>保持图片比例与原始文件。动态图片转换为静态图。</p>
                </div>
                <div className="tools-file-conversion-convert">
                    <Button type="primary" block icon={<FileInput size={16} />} disabled={importing || !available.length} loading={busy} onClick={convert}>开始转换</Button>
                </div>
            </section>

            <section className="tools-file-conversion-panel tools-file-conversion-results" aria-label="转换结果">
                <header className="tools-file-conversion-head"><h2>转换结果 <small>{outputs.length}</small></h2></header>
                <div className="tools-file-conversion-preview">{active && outputUrl ? <img src={outputUrl} alt="转换结果预览" /> : <div className="tools-file-conversion-empty">
                    <FileInput size={34} strokeWidth={1.3} aria-hidden="true" />
                    <strong>结果会显示在这里</strong><small>选择文件和目标格式，开始本地转换</small>
                </div>}</div>
                {outputs.length ? <ul className="tools-file-conversion-outputs">
                    {outputs.map((output) => <li key={output.id}><button type="button" aria-pressed={output.id === activeId}
                        onClick={() => setActiveId(output.id)}>
                        <FileImage size={15} aria-hidden="true" /><strong>{output.file.name}</strong>
                        <small>{output.width} × {output.height} px · {formatBytes(output.file.size)}</small>
                    </button></li>)}
                </ul> : null}
                {active && outputUrl ? <div className="tools-file-conversion-result-actions">
                    {resultActions}
                    <a href={outputUrl} download={active.file.name}><Download size={16} aria-hidden="true" />下载所选结果</a>
                </div> : null}
            </section>
        </div>
    </section>;
}
