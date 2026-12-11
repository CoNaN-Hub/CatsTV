import { readPsd, writePsd, type Layer, type Psd } from "ag-psd";
import { Button, Checkbox, Input, Segmented, Select } from "antd";
import { FileUp } from "lucide-react";
import { useRef, useState } from "react";
import { useNavigate } from "react-router";

import { cancelAtelierGeneration, listAtelierModels, readAtelierGeneration, submitAtelierGeneration } from "../atelier-ai/bridge";
import { createAtelierResultSaver } from "../atelier/transfer";
import { toolCanvasResultPath } from "../tools-delivery";
import { exportGameToolFile } from "./game-tool-delivery";
import { FileButton, LayeredPreview, useLayeredToolOperation } from "./layered-tool-common";
import { canvasPng, createRasterCanvas, inspectUiPsd, renderLayerComposition, type UiLayer, type UiPsdProject } from "./psd-project";

type WorkshopDocument = { original: File; inspection: UiPsdProject };
type Variant = { image: Blob; pixels: ImageData };

async function fitLayer(blob: Blob, width: number, height: number): Promise<Variant> {
    const bitmap = await createImageBitmap(blob);
    try {
        const { canvas, context } = createRasterCanvas(width, height);
        context.drawImage(bitmap, 0, 0, width, height);
        return { image: await canvasPng(canvas), pixels: context.getImageData(0, 0, width, height) };
    } finally { bitmap.close(); }
}

function orderedLayers(psd: Psd): Layer[] {
    const visit = (layers: Layer[]): Layer[] => layers.flatMap((layer) => [layer, ...visit(layer.children ?? [])]);
    return visit(psd.children ?? []);
}

function eligible(layer: UiLayer) { return layer.kind === "image" && Boolean(layer.image) && layer.width > 0 && layer.height > 0; }

export function PsdEditWorkshop({ projectId }: { projectId?: string }) {
    const navigate = useNavigate();
    const [document, setDocument] = useState<WorkshopDocument>();
    const [selected, setSelected] = useState<string[]>([]);
    const [viewed, setViewed] = useState<string>();
    const [variants, setVariants] = useState<Record<string, Variant>>({});
    const [composite, setComposite] = useState<File>();
    const [previewMode, setPreviewMode] = useState<"composite" | "layer">("composite");
    const [prompt, setPrompt] = useState("");
    const [model, setModel] = useState<string>();
    const [saver] = useState(createAtelierResultSaver);
    const activeTask = useRef<string | undefined>(undefined);
    const operation = useLayeredToolOperation();
    const models = listAtelierModels("image").filter((item) => item.supportsImageReference);
    const selectedModel = models.find((item) => item.id === model) ?? models.find((item) => item.preferred) ?? models[0];
    const viewedLayer = document?.inspection.layers.find((layer) => layer.id === viewed);

    function openPsd(file: File) {
        void operation.run("正在读取 PSD 图层…", async (signal) => {
            const inspection = await inspectUiPsd(file, signal);
            signal.throwIfAborted();
            setDocument({ original: file, inspection });
            setViewed(inspection.layers.find(eligible)?.id);
            setSelected([]);
            setVariants({});
            setComposite(undefined);
            setPreviewMode("composite");
            return `读取了 ${inspection.layers.length} 个图层及分组。`;
        });
    }

    function openVariant(file: File) {
        if (!viewedLayer || !eligible(viewedLayer)) return;
        void operation.run("正在读取替换图层…", async (signal) => {
            const replacement = await fitLayer(file, viewedLayer.width, viewedLayer.height);
            signal.throwIfAborted();
            setVariants((previous) => ({ ...previous, [viewedLayer.id]: replacement }));
            setComposite(undefined);
            setPreviewMode("layer");
            return `已准备替换「${viewedLayer.name}」。`;
        });
    }

    function produceVariants() {
        if (!document || !selectedModel || !selected.length || !prompt.trim()) return;
        void operation.run("正在生成所选图层的副本…", async (signal) => {
            const layers = document.inspection.layers.filter((layer) => selected.includes(layer.id) && eligible(layer));
            for (const layer of layers) {
                signal.throwIfAborted();
                const task = await submitAtelierGeneration({
                    toolId: "psd-workbench", mode: "image", model: selectedModel.id,
                    prompt: `按要求修改 PSD 的单个图层「${layer.name}」。保留原图的构图、素材位置以及透明区域。只输出当前图层，不加入说明文字。用户指令：${prompt.trim()}`,
                    images: [{ file: layer.image, name: `${layer.name}.png` }], options: { count: 1 },
                }, { projectId, signal });
                activeTask.current = task.id;
                try {
                    const result = await readAtelierGeneration(task.id, { projectId, signal });
                    if (!result.images[0]?.blob) throw new Error(`模型没有返回图层「${layer.name}」。`);
                    const variant = await fitLayer(result.images[0].blob, layer.width, layer.height);
                    signal.throwIfAborted();
                    setVariants((previous) => ({ ...previous, [layer.id]: variant }));
                    setComposite(undefined);
                } finally { activeTask.current = undefined; }
            }
            return `已生成 ${layers.length} 个图层副本。`;
        });
    }

    async function renderDocument() {
        if (!document) throw new Error("先打开原始 PSD。");
        const { width, height, layers } = document.inspection;
        return renderLayerComposition(width, height, layers.filter((layer) => layer.image).map((layer) => ({
            ...layer, image: variants[layer.id]?.image ?? layer.image,
        })));
    }

    async function previewDocument() {
        const { canvas } = await renderDocument();
        return new File([await canvasPng(canvas)], `${document?.inspection.name || "PSD"}-合成预览.png`, { type: "image/png" });
    }

    function exportPsd() {
        if (!document) return;
        void operation.run("正在写入分层 PSD 副本…", async (signal) => {
            if (!Object.keys(variants).length) {
                const status = await exportGameToolFile({ name: `${document.inspection.name}-副本.psd`, blob: document.original }, { signal });
                return status === "saved" ? "分层 PSD 副本已导出。" : "";
            }
            const sourceBytes = await document.original.arrayBuffer();
            const psd = readPsd(sourceBytes, { useImageData: true, skipThumbnail: true, totalMemoryLimit: 512 * 1024 * 1024 });
            const originalLayers = orderedLayers(psd);
            for (const [index, layer] of document.inspection.layers.entries()) {
                signal.throwIfAborted();
                const replacement = variants[layer.id];
                const original = originalLayers[index];
                if (!replacement || !original?.imageData) continue;
                const { width, height } = original.imageData;
                original.imageData = replacement.pixels.width === width && replacement.pixels.height === height
                    ? replacement.pixels : (await fitLayer(replacement.image, width, height)).pixels;
            }
            psd.imageData = (await renderDocument()).imageData;
            signal.throwIfAborted();
            const file = new Blob([writePsd(psd)], { type: "image/vnd.adobe.photoshop" });
            const status = await exportGameToolFile({ name: `${document.inspection.name}-副本.psd`, blob: file }, { signal });
            return status === "saved" ? "分层 PSD 副本已导出。" : "";
        });
    }

    if (!document) return <div className="atelier-native-workbench atelier-psd-workshop">
        <section className="atelier-native-drop" onDragOver={(event) => event.preventDefault()} onDrop={(event) => {
            event.preventDefault();
            const file = event.dataTransfer.files[0];
            if (file && /\.psd$/i.test(file.name)) openPsd(file);
        }}>
            <FileUp aria-hidden="true" size={30} />
            <h2>选择 PSD 文件</h2>
            <p>查看原图及图层，替换指定图层并导出一份 PSD 副本。</p>
            <FileButton label="打开 PSD" accept=".psd,image/vnd.adobe.photoshop" disabled={operation.busy} onFile={openPsd} />
        </section>
        {operation.error ? <p className="tools-error" role="alert">{operation.error}</p> : null}
        {operation.message ? <p role="status">{operation.message}</p> : null}
    </div>;

    return <div className="atelier-native-workbench atelier-psd-workshop">
        <div className="atelier-native-toolbar">
            <FileButton label="打开 PSD" accept=".psd,image/vnd.adobe.photoshop" disabled={operation.busy} onFile={openPsd} />
            <strong>{document.inspection.name}</strong>
            <span className="atelier-native-spacer" />
            <Button type="primary" disabled={operation.busy} onClick={exportPsd}>导出分层副本</Button>
            {operation.busy ? <Button onClick={() => {
                const task = activeTask.current;
                operation.cancel();
                if (task) void cancelAtelierGeneration(task, { projectId }).catch((error: Error) => operation.setError(error.message));
            }}>取消</Button> : null}
        </div>
        <div className="atelier-psd-editor">
            <section className="atelier-native-panel atelier-psd-tree" aria-label="PSD 图层">
                <h2>PSD 图层</h2>
                <div className="atelier-native-layers">{[...document.inspection.layers].reverse().map((layer) => <div key={layer.id} className="atelier-native-layer-row">
                    <Checkbox aria-label={`选择图层 ${layer.name}`} checked={selected.includes(layer.id)} disabled={!eligible(layer) || operation.busy}
                        onChange={(event) => setSelected((previous) => event.target.checked ? [...previous, layer.id] : previous.filter((id) => id !== layer.id))} />
                    <button type="button" aria-pressed={viewed === layer.id} onClick={() => { setViewed(layer.id); setPreviewMode("layer"); }}>
                        <span>{layer.name}</span><small>{variants[layer.id] ? "已生成" : layer.kind === "group" ? "组" : `${layer.width}×${layer.height}`}</small>
                    </button>
                </div>)}</div>
            </section>
            <section className="atelier-native-panel atelier-psd-stage" aria-label="图层与合成预览">
                <div className="atelier-native-toolbar">
                    <h2>预览</h2><span className="atelier-native-spacer" />
                    <Segmented<"composite" | "layer"> aria-label="工坊预览模式" value={previewMode} onChange={setPreviewMode}
                        options={[{ value: "composite", label: "整屏合成" }, { value: "layer", label: "图层对照", disabled: !viewedLayer }]} />
                </div>
                {previewMode === "composite" || !viewedLayer ?
                    <LayeredPreview image={composite ?? document.inspection.preview} alt="PSD 合成" empty="尚无可预览的合成图。" /> :
                    <div className="atelier-native-compare">
                        <LayeredPreview image={viewedLayer.image} alt="所选原始图层" empty="当前分组没有独立的像素。"><small>原始层</small></LayeredPreview>
                        <LayeredPreview image={variants[viewedLayer.id]?.image} alt="所选图层副本" empty="还未导入替换图或重绘。"><small>预备替换</small></LayeredPreview>
                    </div>}
                <Button disabled={operation.busy} onClick={() => void operation.run("正在合成副本…", async () => {
                    setComposite(await previewDocument());
                    setPreviewMode("composite");
                })}>生成合成预览</Button>
                {composite ? <div className="atelier-native-toolbar">
                    <Button disabled={operation.busy} onClick={() => void operation.run("正在保存预览…", async () => { await saver([composite]); return "预览已入库。"; })}>预览入库</Button>
                    {projectId ? <Button disabled={operation.busy} onClick={() => void operation.run("正在发送预览…", async () => {
                        navigate(toolCanvasResultPath(projectId, await saver([composite])));
                    })}>发送到画布</Button> : null}
                </div> : null}
            </section>
            <section className="atelier-native-panel atelier-psd-replace" aria-label="重绘设置">
                <h2>图层修改</h2>
                <FileButton label="导入图层替换图" accept="image/*" disabled={!viewedLayer || !eligible(viewedLayer) || operation.busy} onFile={openVariant} />
                {viewedLayer && variants[viewedLayer.id] ? <Button disabled={operation.busy} onClick={() => {
                    setVariants(({ [viewedLayer.id]: _variant, ...remaining }) => remaining);
                    setComposite(undefined);
                }}>恢复原始图层</Button> : null}
                <label>图层处理要求<Input.TextArea value={prompt} onChange={(event) => setPrompt(event.target.value)} disabled={operation.busy} rows={4} /></label>
                <Select aria-label="图层重绘模型" placeholder="选择支持参考图的模型" value={selectedModel?.id} onChange={setModel} disabled={operation.busy}
                    options={models.map((item) => ({ value: item.id, label: item.label }))} />
                <Button type="primary" disabled={!document || !selected.length || !selectedModel || !prompt.trim() || operation.busy}
                    onClick={produceVariants}>批量重绘所选图层</Button>
            </section>
        </div>
        {operation.error ? <p className="tools-error" role="alert">{operation.error}</p> : null}
        {operation.message ? <p role="status">{operation.message}</p> : null}
    </div>;
}
