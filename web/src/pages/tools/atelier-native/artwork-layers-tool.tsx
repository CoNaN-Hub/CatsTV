import { Button, Checkbox, Input, Modal, Segmented, Select } from "antd";
import { Upload } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { sanitizeDownloadFileName } from "@/lib/canvas/canvas-media-download";
import { createClientId } from "@/lib/client-id";
import { createAtelierResultSaver } from "../atelier/transfer";
import type { ToolSource } from "../tools-ai-contract";
import { toolCanvasResultPath } from "../tools-delivery";
import { analyzeArtwork, checkedElements, splitArtwork, type ArtworkSource } from "./artwork-layers";
import { exportGameToolArchive, exportGameToolFile } from "./game-tool-delivery";
import { FileButton, LayeredPreview, useBlobPreview, useInitialLayeredImage, useLayeredModel, useLayeredToolOperation } from "./layered-tool-common";
import { canvasPng, createRasterCanvas, encodeLayeredPsd, type RasterLayer } from "./psd-project";
import { assertSketchSize } from "./sketch-project";

type View = "source" | "composition" | "layer";
type Confirmation = { title: string; detail: string; accept: string; action: () => void };

function parseDraft(draft: string) {
    try {
        return { elements: checkedElements(draft.split(/\r?\n/).map(name => name.trim()).filter(Boolean)), problem: "" };
    } catch (error) {
        return { elements: [], problem: error instanceof Error ? error.message : "请检查前景元素。" };
    }
}

function PreviewLayer({ layer, source }: { layer: RasterLayer; source: ArtworkSource }) {
    const url = useBlobPreview(layer.image);
    const { width, height } = source;
    return url ? <img src={url} alt={layer.name} style={{
        position: "absolute", opacity: layer.opacity,
        left: `${layer.x / width * 100}%`, top: `${layer.y / height * 100}%`,
        inlineSize: `${layer.width / width * 100}%`, blockSize: `${layer.height / height * 100}%`,
    }} /> : null;
}

// PNG files keep their positions on transparent, original-size canvases.
async function pngFiles(source: ArtworkSource, layers: RasterLayer[], signal: AbortSignal) {
    const files: File[] = [];
    for (const [index, layer] of layers.entries()) {
        signal.throwIfAborted();
        if (!layer.image) throw new Error("图层缺少图片，无法导出。");
        const name = String(index + 1).padStart(2, "0") + "-" + sanitizeDownloadFileName(layer.name, "图层") + ".png";
        if (layer.image.type === "image/png" && layer.opacity === 1 && !layer.x && !layer.y &&
            layer.width === source.width && layer.height === source.height) {
            files.push(new File([layer.image], name, { type: "image/png" }));
            continue;
        }
        const bitmap = await createImageBitmap(layer.image);
        try {
            const { canvas, context } = createRasterCanvas(source.width, source.height);
            context.globalAlpha = layer.opacity;
            context.drawImage(bitmap, layer.x, layer.y);
            files.push(new File([await canvasPng(canvas)], name, { type: "image/png" }));
        } finally { bitmap.close(); }
    }
    signal.throwIfAborted();
    return files;
}

export function ArtworkLayersTool({ projectId, initialSource }: { projectId?: string; initialSource?: ToolSource }) {
    const navigate = useNavigate();
    const [saveResults] = useState(createAtelierResultSaver);
    const [source, setSource] = useState<ArtworkSource>();
    const [layers, setLayers] = useState<RasterLayer[]>([]);
    const [previous, setPrevious] = useState<RasterLayer[]>([]);
    const [view, setView] = useState<View>("source");
    const [selected, setSelected] = useState("");
    const [draft, setDraft] = useState("");
    const [confirm, setConfirm] = useState<Confirmation>();
    const [progress, setProgress] = useState("");
    const operation = useLayeredToolOperation();
    const { busy } = operation;
    const planner = useLayeredModel("text", true);
    const painter = useLayeredModel("image", true);
    const { elements, problem } = parseDraft(draft);
    const multi = painter.model?.supportsImageLayers === true;
    const calls = multi ? 1 : elements.length + 1;
    const visible = layers.filter(layer => layer.visible);
    const shown = view === "layer" ? layers.filter(layer => layer.id === selected) : visible;

    async function load(file: File, signal: AbortSignal, incoming?: ToolSource) {
        const image = await createImageBitmap(file).catch(() => { throw new Error("无法读取图片，请选择有效的 PNG、JPEG 或 WebP 文件。"); });
        const { width, height } = image;
        image.close();
        assertSketchSize(width, height);
        signal.throwIfAborted();
        setSource({ file, width, height, resourceId: incoming?.resourceId, uploadKey: "layers-source:" + createClientId() });
        setLayers([]);
        setPrevious([]);
        setDraft("");
        setSelected("");
        setView("source");
    }
    const override = useInitialLayeredImage(initialSource, load, operation.setError);
    function accept(file: File) {
        override();
        const action = () => void operation.run("正在读取图片…", signal => load(file, signal));
        if (!layers.length && !draft.trim()) return action();
        setConfirm({ title: "更换原图？", detail: "将清空当前元素和拆分结果，请先导出需要的图层。", accept: "更换原图", action });
    }

    function analyze() {
        const { model } = planner;
        if (!source || !model) return;
        setConfirm({
            title: "识别图片中的前景元素？", accept: "确认识图",
            detail: model.label + " 将接收原图并执行 1 次识图，费用按渠道计算。" + (draft.trim() ? "识别成功后将替换当前列表。" : ""),
            action: () => void operation.run("正在识别前景…", async signal => {
                const names = await analyzeArtwork({ source, model, projectId, signal });
                signal.throwIfAborted();
                setDraft(names.join("\n"));
                return "请检查前景列表，调整后再开始拆分。";
            }),
        });
    }

    function split() {
        const { model } = painter;
        if (!source || !model || problem || (!multi && !elements.length)) return;
        setConfirm({
            title: `提交 ${calls} 次图像任务？`, accept: "确认拆分",
            detail: `${model.label} 将接收原图，费用按渠道计算。` +
                (layers.length ? "新图层返回后将替换当前结果，可恢复上一版。" : ""),
            action: () => void operation.run("正在拆分图层…", async signal => {
                let count = 0;
                try {
                    await splitArtwork({
                        source, model, elements, projectId, signal,
                        onProgress: message => { if (!signal.aborted) setProgress(message); },
                        onLayer: layer => {
                            if (signal.aborted) return;
                            count++;
                            if (count === 1) {
                                setPrevious(layers);
                                setLayers([layer]);
                                setView("composition");
                            } else setLayers(existing => [...existing, layer]);
                            setSelected(layer.id);
                        },
                    });
                    signal.throwIfAborted();
                    if (!count) throw new Error("渠道未返回可用图层。");
                    return `已生成 ${count} 个图层。`;
                } finally { setProgress(""); }
            }),
        });
    }

    function deliver(format: "psd" | "zip" | "canvas") {
        if (!source || !layers.length) return;
        void operation.run("正在整理图层…", async signal => {
            const name = sanitizeDownloadFileName(source.file.name.replace(/\.[^.]+$/, ""), "图片") + "-图层拆分";
            if (format === "canvas") {
                if (!projectId || !visible.length) return;
                const assets = await saveResults(await pngFiles(source, visible, signal));
                signal.throwIfAborted();
                navigate(toolCanvasResultPath(projectId, assets));
                return;
            }
            const result = format === "psd"
                ? await exportGameToolFile({ name: name + ".psd", blob: await encodeLayeredPsd(source.width, source.height, layers) }, { signal })
                : await exportGameToolArchive(name + ".zip", (await pngFiles(source, layers, signal)).map(blob => ({ name: blob.name, blob })), { signal });
            return result === "saved" ? "图层已导出。" : "";
        });
    }

    const fileButton = <FileButton label={source ? "更换图片" : "上传图片"} primary={!source}
        accept="image/png,image/jpeg,image/webp" disabled={busy} onFile={accept} />;
    return <div className="atelier-native-workbench atelier-artwork">
        <div className="atelier-character-editor">
            <section className="atelier-native-panel atelier-character-stage" aria-label="拆分预览">
                <div className="atelier-native-toolbar">
                    <h2>预览</h2>
                    {source && <small>{source.width} × {source.height}</small>}
                    <span className="atelier-native-spacer" />
                    <Segmented<View> value={view} onChange={setView} options={[
                        { value: "source", label: "原图" },
                        { value: "composition", label: "合成", disabled: !layers.length },
                        { value: "layer", label: "单层", disabled: !selected },
                    ]} />
                    {source && fileButton}
                </div>
                {!source ? <div className="atelier-native-drop">
                    <Upload size={24} aria-hidden />
                    <h2>选择一张图片</h2>
                    <p>上传海报、插画或照片，拆出独立前景和背景。</p>
                    {fileButton}
                    <small>PNG、JPEG 或 WebP</small>
                </div> : view === "source" ? <LayeredPreview image={source.file} alt="原图预览" empty="正在读取原图…" /> :
                    <div className="atelier-native-preview">
                        <div className="atelier-artwork-stack" style={{ aspectRatio: source.width / source.height,
                            width: `min(100%, ${46 * source.width / source.height}vh)` }}>
                            {shown.map(layer => <PreviewLayer key={layer.id} layer={layer} source={source} />)}
                        </div>
                    </div>}
                {layers.length > 0 && <div className="atelier-native-toolbar">
                    <Button disabled={busy} onClick={() => deliver("psd")}>导出分层 PSD</Button>
                    <Button disabled={busy} onClick={() => deliver("zip")}>导出 PNG 包</Button>
                    {projectId && <Button disabled={busy || !visible.length} onClick={() => deliver("canvas")}>发送可见图层到画布</Button>}
                    <small>PSD 保留显隐状态，PNG 包含全部图层。</small>
                </div>}
            </section>

            <section className="atelier-native-panel atelier-character-settings" aria-label="拆分设置">
                <h2>拆分设置</h2>
                <label>识图模型（可选）
                    <Select aria-label="识图模型" {...planner.picker} disabled={busy || !planner.picker.options.length} />
                </label>
                <Button disabled={!source || !planner.model || busy} onClick={analyze}>识别前景 · 1 次识图</Button>
                <label>前景元素
                    <Input.TextArea aria-label="前景元素" placeholder={"每行一个元素，例如\n左侧的红色汽车\n远处的路牌"}
                        value={draft} disabled={busy} onChange={event => setDraft(event.target.value)} autoSize={{ minRows: 4, maxRows: 8 }} />
                </label>
                <small>每行一个，最多 7 个。背景会单独生成。</small>
                {problem && <p className="tools-error" role="alert">{problem}</p>}
                <label>拆分模型
                    <Select aria-label="拆分模型" {...painter.picker} disabled={busy || !painter.picker.options.length} />
                </label>
                <small>{multi ? "模型一次返回多个图层，可留空前景列表。" :
                    "先补绘背景，再为每个前景生成一张蒙版，保留原图颜色。"}</small>
                <Button type="primary" disabled={busy || !source || !painter.model || Boolean(problem) || (!multi && !elements.length)} onClick={split}>
                    {layers.length ? "重新拆分" : "开始拆分"}{painter.model && (multi || elements.length > 0) && !problem ? ` · ${calls} 次图像任务` : ""}
                </Button>
                {busy && <Button onClick={operation.cancel}>停止等待</Button>}
                {busy && <small>停止等待后，已发出的任务仍可能计费。</small>}
                {operation.error && <p className="tools-error" role="alert">{operation.error}</p>}
                {(progress || operation.message) && <p role="status">{progress || operation.message}</p>}
            </section>

            {layers.length > 0 && <section className="atelier-native-panel atelier-character-parts" aria-label="拆分图层">
                <div className="atelier-native-toolbar">
                    <h2>图层</h2><small>已显示 {visible.length} / {layers.length}</small>
                    <span className="atelier-native-spacer" />
                    {previous.length > 0 && <Button size="small" disabled={busy} onClick={() => {
                        setLayers(previous);
                        setPrevious([]);
                        setSelected(previous[0].id);
                        setView("composition");
                    }}>恢复上一版</Button>}
                </div>
                <div className="atelier-native-layers">{layers.slice().reverse().map(layer =>
                    <div className="atelier-native-layer-row" key={layer.id}>
                        <Checkbox aria-label={`显示${layer.name}`} checked={layer.visible} disabled={busy} onChange={event => {
                            const visible = event.target.checked;
                            setLayers(current => current.map(item => item.id === layer.id ? { ...item, visible } : item));
                            setView("composition");
                        }} />
                        <button type="button" aria-pressed={view === "layer" && selected === layer.id}
                            onClick={() => { setSelected(layer.id); setView("layer"); }}>{layer.name}</button>
                    </div>)}</div>
            </section>}
        </div>
        <Modal title={confirm?.title} open={!!confirm} onCancel={() => setConfirm(undefined)} cancelText="取消" okText={confirm?.accept}
            onOk={() => { setConfirm(undefined); confirm?.action(); }}>
            <p>{confirm?.detail}</p>
        </Modal>
    </div>;
}
