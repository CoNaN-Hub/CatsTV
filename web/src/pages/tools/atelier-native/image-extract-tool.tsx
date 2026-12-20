import { Button, Input, InputNumber, Select } from "antd";
import { Boxes } from "lucide-react";
import { useState } from "react";
import { AppModal } from "@/components/ui/product/app-modal";
import { createClientId } from "@/lib/client-id";
import type { ToolSource } from "../tools-ai-contract";
import { analyzeArtwork, checkedElements, readArtworkSource, splitArtwork, type ArtworkSource } from "./artwork-layers";
import { FileButton, LayeredPreview, useInitialLayeredImage, useLayeredModel, useLayeredToolOperation } from "./layered-tool-common";
import { LayerEditor } from "./layer-editor";
import { canvasPng, inspectUiPsd, renderLayerComposition, type RasterLayer } from "./psd-project";
import { assertSketchSize } from "./sketch-project";

type Confirmation = { title: string; detail: string; accept: string; action: () => void };

export function ImageExtractTool({ projectId, initialSource }: { projectId?: string; initialSource?: ToolSource }) {
    const [source, setSource] = useState<ArtworkSource>();
    const [layers, setLayers] = useState<RasterLayer[]>([]);
    const [revision, setRevision] = useState(0);
    const [planning, setPlanning] = useState(true);
    const [names, setNames] = useState("");
    const [instructions, setInstructions] = useState("");
    const [count, setCount] = useState<number | null>(null);
    const [resolution, setResolution] = useState<string>();
    const [progress, setProgress] = useState("");
    const [confirm, setConfirm] = useState<Confirmation>();
    const operation = useLayeredToolOperation();
    const planner = useLayeredModel("text", true);
    const painter = useLayeredModel("image", true);
    const { model } = painter;
    const multi = model?.supportsImageLayers;
    const busy = operation.busy;
    const available = multi ? [] : model?.resolutions ?? [];
    const chosenResolution = available.find(r => r === resolution);
    let elements: string[] = [];
    let problem = "";
    try { elements = checkedElements(names.split(/\r?\n/).map(s => s.trim()).filter(Boolean)); }
    catch (error) { problem = (error as Error).message; }
    const tasks = multi ? 1 : elements.length ? elements.length + 1 : 0;

    async function load(file: File, signal: AbortSignal, incoming?: ToolSource) {
        let next: ArtworkSource, images: RasterLayer[] = [];
        if (/\.psd$/i.test(file.name)) {
            const psd = await inspectUiPsd(file, signal);
            assertSketchSize(psd.width, psd.height);
            images = psd.layers.filter(l => l.kind !== "group" && l.image);
            if (!images.length) throw Error("没有可以展开的像素图层。");
            const preview = psd.preview ?? await canvasPng((await renderLayerComposition(psd.width, psd.height, images)).canvas);
            next = { file: new File([preview], psd.name + ".png", { type: "image/png" }),
                width: psd.width, height: psd.height, uploadKey: "psd-source:" + createClientId() };
        } else next = await readArtworkSource(file, signal, incoming);
        signal.throwIfAborted();
        setSource(next);
        setRevision(v => v + 1);
        setLayers(images);
        setPlanning(!images.length);
        setNames("");
        setInstructions("");
        setCount(null);
        if (images.length) return "已按像素图层导入 PSD。图层组、文字和特殊混合效果将按栅格预览处理。";
    }
    const override = useInitialLayeredImage(initialSource, load, operation.setError);
    function accept(file: File) {
        override();
        const action = () => void operation.run("正在读取图片…", signal => load(file, signal));
        if (!layers.length && !names.trim() && !instructions.trim()) return action();
        setConfirm({ title: "更换图片？", detail: "将替换当前工作台的内容，请先导出需要保留的图层。", accept: "更换图片", action });
    }
    function analyze() {
        const reader = planner.model;
        if (!source || !reader) return;
        setConfirm({
            title: "识别画面前后关系？", accept: "确认识图",
            detail: reader.label + " 将接收原图，执行 1 次识图，费用按渠道计算。识别结果会替换前景清单。",
            action: () => void operation.run("正在识别画面…", async signal => {
                const list = await analyzeArtwork({ source, projectId, model: reader, signal, toolId: "image-extract", instructions, layerCount: count ?? undefined });
                signal.throwIfAborted();
                setNames(list.join("\n"));
                return "已按从后到前的顺序列出前景，请核对后拆解。";
            }),
        });
    }
    function split() {
        if (!source || !model || !tasks || problem) return;
        setConfirm({
            title: "提交 " + tasks + " 次图像任务？", accept: "确认拆解",
            detail: model.label + " 将接收原图。" + (multi ? "等待模型一次返回多层。" : "先生成背景，再分别提取 " + elements.length + " 个前景。") +
                (layers.length ? "完成后会替换当前图层。" : "") + "费用按渠道计算。停止等待后已发出的任务仍可能计费。",
            action: () => void operation.run("正在准备拆解…", async signal => {
                const result: RasterLayer[] = [];
                try {
                    await splitArtwork({ source, model, elements, projectId, signal, instructions,
                        toolId: "image-extract", layerCount: count ?? undefined, resolution: chosenResolution,
                        onProgress: setProgress, onLayer: layer => result.push(layer) });
                    signal.throwIfAborted();
                    if (result.length < 2) throw Error("未收到足够的独立图层。");
                    setRevision(v => v + 1);
                    setLayers(result);
                    setPlanning(false);
                    return "已拆解为 " + result.length + " 层。";
                } finally {
                    if (!layers.length && result.length) setLayers(result);
                    setProgress("");
                }
            }),
        });
    }
    const upload = <FileButton label={source ? "更换图片" : "上传图片"} primary={!source} disabled={busy}
        accept="image/png,image/jpeg,image/webp,.psd" onFile={accept} />;
    const back = layers.length > 0 && <Button disabled={busy} onClick={() => setPlanning(false)}>返回图层</Button>;
    return <div className="atelier-native-workbench image-extract">
        {source && layers.length > 0 && <section hidden={planning} className="atelier-native-panel extract-workspace">
            <div className="atelier-native-toolbar">
                <h2>分层预览</h2>
                <small>{source.width} × {source.height}</small>
                <span className="atelier-native-spacer" />
                <Button onClick={() => setPlanning(true)}>拆解设置</Button>
                {upload}
            </div>
            <div className="extract-document">
                <LayerEditor key={revision} source={source} layers={layers} onChange={setLayers} projectId={projectId} disabled={busy} toolId="image-extract" />
            </div>
        </section>}
        {planning && <div className="extract-layout">
            <section className="atelier-native-panel extract-preview">
                <div className="atelier-native-toolbar">
                    <h2>原图</h2>
                    {source && <small>{source.width} × {source.height}</small>}
                    <span className="atelier-native-spacer" />{back}{source && upload}
                </div>
                {source ? <LayeredPreview image={source.file} alt="原图预览" empty="正在读取…" /> :
                    <div className="atelier-native-drop">
                        <Boxes size={24} aria-hidden />
                        <h2>选择一张图片</h2>
                        <p>拆出有前后关系的图层，在 3D 视图中逐层编辑。</p>
                        {upload}
                        <small>PNG、JPEG、WebP 或分层 PSD。导入 PSD 可直接展开像素层。</small>
                    </div>}
            </section>
            <section className="atelier-native-panel" aria-label="拆解设置">
                <h2>拆解设置</h2>
                <label>拆分模型
                    <Select aria-label="拆分模型" {...painter.picker} disabled={busy || !painter.picker.options.length} />
                </label>
                <div className="atelier-native-fields">
                    <label>期望层数（含背景）
                        <InputNumber aria-label="期望层数" min={2} max={8} precision={0} placeholder="自动" value={count} disabled={busy}
                            onChange={value => setCount(value)} />
                    </label>
                    {available.length > 0 && <label>清晰度<Select aria-label="清晰度" disabled={busy} value={chosenResolution}
                        allowClear placeholder="自动" onChange={setResolution} options={available.map(value => ({ value, label: value }))} /></label>}
                </div>
                <label>拆解要求（可选）
                    <Input.TextArea aria-label="拆解要求" placeholder="例如，分别保留近景的树和远处的山" rows={2}
                        disabled={busy} value={instructions} onChange={e => setInstructions(e.target.value)} />
                </label>
                <label>识图模型（可选）
                    <Select aria-label="识图模型" {...planner.picker} disabled={busy || !planner.picker.options.length} />
                </label>
                <Button onClick={analyze} disabled={busy || !source || !planner.model}>识别前景 · 1 次识图</Button>
                <label>前景清单
                    <Input.TextArea aria-label="前景清单" placeholder="从后往前，每行一个元素，最多 7 个" rows={3} value={names}
                        disabled={busy} onChange={e => setNames(e.target.value)} />
                </label>
                <small>{multi ? "可留空清单，实际层数由模型返回。" : "可识别或手填。期望层数用于识图，拆解按清单生成背景和各个前景。"}</small>
                {problem && <p className="tools-error" role="alert">{problem}</p>}
                <Button type="primary" onClick={split} disabled={busy || !source || !model || !!problem || !tasks}>
                    开始 3D 拆解{tasks > 0 && !problem ? " · " + tasks + " 次图像任务" : ""}
                </Button>
                {busy && <Button onClick={operation.cancel}>停止等待</Button>}
            </section>
        </div>}
        {operation.error && <p role="alert" className="tools-error">{operation.error}</p>}
        {(progress || operation.message) && <div role="status" className="extract-brief">{progress || operation.message}</div>}
        <AppModal open={!!confirm} title={confirm?.title} okText={confirm?.accept} cancelText="取消"
            onCancel={() => setConfirm(undefined)} onOk={() => { setConfirm(undefined); confirm?.action(); }}>
            <p>{confirm?.detail}</p>
        </AppModal>
    </div>;
}
