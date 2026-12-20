import { Button, Checkbox, Input, InputNumber, Select } from "antd";
import { Boxes } from "lucide-react";
import { useState } from "react";
import { AppModal } from "@/components/ui/product/app-modal";
import { createClientId } from "@/lib/client-id";
import type { ToolSource } from "../tools-ai-contract";
import { analyzeDepth, checkedElements, readArtworkSource, splitArtwork, type ArtworkSource } from "./artwork-layers";
import { depthSplitPlan, editedCheckpoint, stepLabel, type DepthTarget, type SplitCheckpoint } from "./depth-split-plan";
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
    const [details, setDetails] = useState<DepthTarget[]>([]);
    const [checkpoint, setCheckpoint] = useState<SplitCheckpoint>();
    const [instructions, setInstructions] = useState("");
    const [count, setCount] = useState<number | null>(null);
    const [resolution, setResolution] = useState<string>();
    const [progress, setProgress] = useState("");
    const [confirm, setConfirm] = useState<Confirmation>();
    const operation = useLayeredToolOperation();
    const planner = useLayeredModel("text", true);
    const painter = useLayeredModel("image", true);
    const { model } = painter;
    const busy = operation.busy;
    let elements: string[] = [];
    let problem = "";
    try { elements = checkedElements(names.split(/\r?\n/).map(s => s.trim()).filter(Boolean)); }
    catch (error) { problem = (error as Error).message; }
    const targets = elements.map(name => details.find(item => item.name === name) ?? { name, occluded: false, detail: "" });
    const multi = model?.supportsImageLayers && !targets.some(target => target.occluded);
    const available = multi ? [] : model?.resolutions ?? [];
    const chosenResolution = available.find(r => r === resolution);
    const plan = depthSplitPlan({
        sourceKey: source?.uploadKey, projectId, modelId: model?.id, plannerId: planner.model?.id, native: !!model?.supportsImageLayers,
        resolution: chosenResolution, instructions, layerCount: count ?? undefined, targets,
    }, problem ? undefined : checkpoint);
    const tasks = plan.pending.length;
    const resume = plan.kept.length > 0;
    function adjust(target: DepthTarget, patch: Partial<DepthTarget>) {
        setDetails(targets.map(item => item === target ? { ...item, ...patch } : item));
        setCheckpoint(undefined);
    }
    function editLayers(next: RasterLayer[]) {
        setLayers(next);
        if (!checkpoint) return;
        const updated = editedCheckpoint(checkpoint, layers, next);
        setCheckpoint(updated);
        if (!updated) operation.setError("图层已变更，无法继续之前的拆解。当前编辑已保留，重新拆解前请先导出。");
    }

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
        setDetails([]);
        setCheckpoint(undefined);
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
            detail: reader.label + " 将接收原图，执行 1 次识图，费用按渠道计算。识别结果会替换前景清单和遮挡说明。" +
                (resume ? "重新识别后需从头拆解。" : ""),
            action: () => void operation.run("正在识别画面…", async signal => {
                const list = await analyzeDepth({ source, projectId, model: reader, signal, toolId: "image-extract", instructions, layerCount: count ?? undefined });
                signal.throwIfAborted();
                setNames(list.map(item => item.name).join("\n"));
                setDetails(list);
                setCheckpoint(undefined);
                return "已按从后到前的顺序列出前景，请核对需要补全的目标。";
            }),
        });
    }
    function split() {
        if (!source || !model || !tasks || problem) return;
        setConfirm({
            title: "提交 " + tasks + " 次图像任务？", accept: "确认拆解",
            detail: model.label + " 将接收原图。" +
                (resume ? "保留已完成的 " + plan.kept.length + " 层，未完成部分会作为新任务提交。" : "") +
                "本次将" + plan.pending.map(stepLabel).join("、") + "。" +
                (layers.length ? "完成后会替换当前图层。" : "") + "费用按渠道计算。停止等待后已发出的任务仍可能计费。",
            action: () => void operation.run("正在准备拆解…", async signal => {
                const result = [...plan.kept];
                try {
                    await splitArtwork({ source, model, elements, projectId, signal, instructions,
                        toolId: "image-extract", layerCount: count ?? undefined, resolution: chosenResolution,
                        depth: { targets, completed: plan.kept.length },
                        onProgress: setProgress, onLayer: layer => result.push(layer) });
                    signal.throwIfAborted();
                    if (result.length < 2) throw Error("未收到足够的独立图层。");
                    setRevision(v => v + 1);
                    setLayers(result);
                    setCheckpoint(undefined);
                    setPlanning(false);
                    return "已拆解为 " + result.length + " 层。";
                } finally {
                    if (!multi && result.length && result.length < plan.total) {
                        setCheckpoint({ key: plan.key, layers: result });
                        if (!layers.length || layers === checkpoint?.layers) setLayers(result);
                    }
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
                <LayerEditor key={revision} source={source} layers={layers} onChange={editLayers} projectId={projectId} disabled={busy} toolId="image-extract" />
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
                    <Select aria-label="拆分模型" {...painter.picker} disabled={busy || !painter.picker.options.length}
                        onChange={value => { setCheckpoint(undefined); painter.picker.onChange(value); }} />
                </label>
                <div className="atelier-native-fields">
                    <label>期望层数（含背景）
                        <InputNumber aria-label="期望层数" min={2} max={8} precision={0} placeholder="自动" value={count} disabled={busy}
                            onChange={value => { setCheckpoint(undefined); setCount(value); }} />
                    </label>
                    {available.length > 0 && <label>清晰度<Select aria-label="清晰度" disabled={busy} value={chosenResolution}
                        allowClear placeholder="自动" onChange={value => { setCheckpoint(undefined); setResolution(value); }} options={available.map(value => ({ value, label: value }))} /></label>}
                </div>
                <label>拆解要求（可选）
                    <Input.TextArea aria-label="拆解要求" placeholder="例如，分别保留近景的树和远处的山" rows={2}
                        disabled={busy} value={instructions} onChange={e => { setCheckpoint(undefined); setInstructions(e.target.value); }} />
                </label>
                <label>识图模型（可选）
                    <Select aria-label="识图模型" {...planner.picker} disabled={busy || !planner.picker.options.length}
                        onChange={value => { setCheckpoint(undefined); planner.picker.onChange(value); }} />
                </label>
                <Button onClick={analyze} disabled={busy || !source || !planner.model}>识别前景 · 1 次识图</Button>
                <label>前景清单
                    <Input.TextArea aria-label="前景清单" placeholder="从后往前，每行一个元素，最多 7 个" rows={3} value={names}
                        disabled={busy} onChange={e => { setCheckpoint(undefined); setNames(e.target.value); }} />
                </label>
                {targets.map(target => <div key={target.name}>
                    <Checkbox checked={target.occluded} disabled={busy} onChange={e => adjust(target, { occluded: e.target.checked })}>
                        补全「{target.name}」被遮挡的部分
                    </Checkbox>
                    {target.occluded && <Input.TextArea aria-label={target.name + "的遮挡说明"} value={target.detail}
                        maxLength={400} disabled={busy} autoSize={{ minRows: 1, maxRows: 4 }} placeholder="由谁遮挡、需要补出什么"
                        onChange={e => adjust(target, { detail: e.target.value })} />}
                </div>)}
                <small>{multi ? "模型一次拆出多层，可留空清单。勾选补全后改为逐层生成。" :
                    "先补绘背景。勾选的前景会重绘并补全，其余前景用蒙版提取原图像素。每层 1 次任务。"}</small>
                {problem && <p className="tools-error" role="alert">{problem}</p>}
                {resume && <p>已保留 {plan.kept.length} 层。可继续生成缺失图层，修改拆解设置后需从头开始。</p>}
                <Button type="primary" onClick={split} disabled={busy || !source || !model || !!problem || !tasks}>
                    {resume ? "继续拆解" : "开始 3D 拆解"}{tasks > 0 && !problem ? " · " + tasks + " 次图像任务" : ""}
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
