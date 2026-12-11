import { Button, Checkbox, Input, InputNumber, Segmented, Select, Tag } from "antd";
import { useRef, useState } from "react";
import {
    cancelAtelierGeneration, listAtelierModels, readAtelierGeneration, submitAtelierGeneration,
} from "../atelier-ai/bridge";
import { PsdUnityTool } from "./psd-unity-tool";
import { inspectUiPsd, type UiPsdProject } from "./psd-project";
import type { ToolSource } from "../tools-ai-contract";
import { exportGameToolFile } from "./game-tool-delivery";
import { FileButton, LayeredPreview, useInitialLayeredImage, useLayeredToolOperation } from "./layered-tool-common";
import {
    assertSketchSize, createSketchLayer, createSketchPsdFile, exportSketchProject, exportSketchPsd, importSketchProject,
    readSketchPlan, renderSketchPreview, setSketchLayerImage, sketchAcceptedLayers, type SketchLayer, type SketchProject,
} from "./sketch-project";

const reviewLabels = { draft: "待审", approved: "已通过", changes: "待调整" };

export function SketchUiTool({ projectId, initialSource }: { projectId?: string; initialSource?: ToolSource }) {
    const [project, setProject] = useState<SketchProject>({
        title: "游戏界面", brief: "", width: 1280, height: 720, layers: [],
    });
    const [selected, setSelected] = useState("");
    const [sourceResourceId, setSourceResourceId] = useState<string>();
    const [preview, setPreview] = useState<Blob>();
    const [view, setView] = useState<"source" | "composition" | "layer">("source");
    const [unity, setUnity] = useState<UiPsdProject>();
    const [model, setModel] = useState("");
    const [planner, setPlanner] = useState("");
    const currentTask = useRef<string | undefined>(undefined);
    const operation = useLayeredToolOperation();
    const overrideInitialSource = useInitialLayeredImage(initialSource, (file, signal, incoming) => {
        signal.throwIfAborted();
        setSketchSource(file, incoming.resourceId);
    }, operation.setError);
    const sketchReference = project.source
        ? { file: project.source, name: project.source instanceof File ? project.source.name : "草图.png", resourceId: sourceResourceId }
        : undefined;
    const layer = project.layers.find((item) => item.id === selected);
    const accepted = sketchAcceptedLayers(project);
    const pending = project.layers.filter((item) => item.prompt.trim() && (!item.image || item.review === "changes"));
    const imageModels = listAtelierModels("image").filter((item) => !project.source || item.supportsImageReference);
    const planModels = listAtelierModels("text");
    const chosenModel = imageModels.find((item) => item.id === model) ?? imageModels.find((item) => item.preferred) ?? imageModels[0];
    const chosenPlanner = planModels.find((item) => item.id === planner) ?? planModels.find((item) => item.preferred) ?? planModels[0];

    function update(change: Partial<SketchProject>) {
        setProject((previous) => ({ ...previous, ...change }));
        setPreview(undefined);
    }

    function setSketchSource(file: File, resourceId?: string) {
        setSourceResourceId(resourceId);
        update({ source: file });
        setView("source");
    }

    function changeLayer(layerId: string, change: Partial<SketchLayer>) {
        setProject((previous) => ({
            ...previous, layers: previous.layers.map((item) => item.id === layerId ? { ...item, ...change } : item),
        }));
        setPreview(undefined);
    }

    function appendLayer() {
        const next = createSketchLayer(`图层 ${project.layers.length + 1}`);
        setSelected(next.id);
        setView("layer");
        update({ layers: [...project.layers, next] });
    }

    function reorder(layerId: string, delta: number) {
        const index = project.layers.findIndex((item) => item.id === layerId);
        const target = index + delta;
        if (target < 0 || target >= project.layers.length) return;
        const layers = [...project.layers];
        const [item] = layers.splice(index, 1);
        layers.splice(target, 0, item);
        update({ layers });
    }

    function plan() {
        if (!chosenPlanner || !project.brief.trim()) return;
        void operation.run("正在规划图层…", async (signal) => {
            assertSketchSize(project.width, project.height);
            const task = await submitAtelierGeneration({
                toolId: "sketch-ui-psd", mode: "text", model: chosenPlanner.id,
                prompt: `为 ${project.width}×${project.height} 像素的游戏界面规划独立图层。按从底层到顶层排序，仅输出 JSON 数组，每项为 {"name":"图层名称","prompt":"用于绘制这一层的具体说明","x":0,"y":0}，x/y 是整数像素位置。界面要求：${project.brief}。风格：${project.style || ""}`,
                images: chosenPlanner.supportsImageReference && sketchReference ? [sketchReference] : undefined,
            }, { projectId, signal });
            currentTask.current = task.id;
            try {
                const result = await readAtelierGeneration(task.id, { projectId, signal });
                const layers = readSketchPlan(result.text ?? "");
                signal.throwIfAborted();
                update({ layers: [...project.layers, ...layers] });
                setSelected(layers[0].id);
                setView("layer");
                return `已添加 ${layers.length} 个图层草稿。`;
            } finally { currentTask.current = undefined; }
        });
    }

    function paint(layers: SketchLayer[]) {
        if (!chosenModel || !layers.length) return;
        void operation.run(layers.length > 1 ? "正在逐层精绘…" : "正在绘制选定图层…", async (signal) => {
            for (const item of layers) {
                signal.throwIfAborted();
                const task = await submitAtelierGeneration({
                    toolId: "sketch-ui-psd", mode: "image", model: chosenModel.id,
                    prompt: `为游戏界面绘制一个独立素材。图层：${item.name}。图层要求：${item.prompt}。整体风格：${project.style || ""}。界面要求：${project.brief}。审图意见：${item.reviewNote}。只绘制这个素材，保留完整轮廓，周围应透明。`,
                    images: sketchReference ? [sketchReference] : undefined,
                    options: { count: 1 },
                }, { projectId, signal });
                currentTask.current = task.id;
                try {
                    const result = await readAtelierGeneration(task.id, { projectId, signal });
                    const image = result.images[0];
                    if (!image) throw new Error("任务没有生成图层。");
                    let blob = image.blob;
                    if (!blob && image.url.startsWith("data:image/")) {
                        const response = await fetch(image.url, { signal });
                        if (response.ok) blob = await response.blob();
                    }
                    if (!blob) throw new Error("无法读取模型返回的图片。");
                    const next = await setSketchLayerImage(item, blob);
                    signal.throwIfAborted();
                    changeLayer(item.id, next);
                    setSelected(item.id);
                    setView("layer");
                } finally { currentTask.current = undefined; }
            }
            return `已生成 ${layers.length} 个图层，等待人工审图。`;
        });
    }

    function cancel() {
        const taskId = currentTask.current;
        operation.cancel();
        if (taskId) void cancelAtelierGeneration(taskId, { projectId }).catch((error: unknown) =>
            operation.setError(error instanceof Error ? error.message : "无法取消生成任务。"));
    }

    if (unity) return <>
        <Button onClick={() => setUnity(undefined)}>返回草图任务</Button>
        <PsdUnityTool initialProject={unity} />
    </>;

    const uploadSketch = (file: File) => {
        overrideInitialSource();
        setSketchSource(file);
    };
    const selectLayer = (id: string) => { setSelected(id); setView("layer"); };
    return <div className="atelier-native-workbench atelier-sketch">
        <div className="atelier-native-toolbar atelier-sketch-actions">
            <FileButton label="打开草图工程" accept=".zip" disabled={operation.busy} onFile={(file) => {
                overrideInitialSource();
                void operation.run("正在读取草图工程…", async (signal) => {
                    const restored = await importSketchProject(file);
                    signal.throwIfAborted();
                    setSourceResourceId(undefined);
                    update(restored);
                    selectLayer(restored.layers[0]?.id ?? "");
                    return "草图工程已打开。";
                });
            }} />
            <Button disabled={operation.busy || (!project.layers.length && !project.source && !project.brief.trim())} onClick={() =>
                void operation.run("正在保存草图工程…", async (signal) =>
                    await exportSketchProject(project, signal) === "saved" ? "工程已保存。" : "")}>保存工程</Button>
            {operation.busy ? <Button onClick={cancel}>取消当前操作</Button> : null}
        </div>
        <div className="atelier-sketch-editor">
            <section aria-label="草图设定" className="atelier-native-panel atelier-sketch-brief">
                <h2>草图与风格</h2>
                <label>项目名称<Input value={project.title} disabled={operation.busy} onChange={(event) => update({ title: event.target.value })} /></label>
                <label>策划草图与说明<Input.TextArea autoSize={{ minRows: 4 }} value={project.brief} disabled={operation.busy}
                    placeholder="填写界面元素、用途和布局要求" onChange={(event) => update({ brief: event.target.value })} /></label>
                <div className="atelier-native-drop atelier-sketch-drop" onDragOver={(event) => event.preventDefault()} onDrop={(event) => {
                    event.preventDefault();
                    const file = event.dataTransfer.files[0];
                    if (file && !operation.busy && file.type.startsWith("image/")) uploadSketch(file);
                }}>
                    <FileButton label="导入草图" accept="image/*" disabled={operation.busy} onFile={uploadSketch} />
                </div>
                <label>风格说明<Input value={project.style ?? ""} disabled={operation.busy} onChange={(event) => update({ style: event.target.value })} /></label>
                <div className="atelier-native-fields">
                    <label>宽度<InputNumber min={1} max={8192} disabled={operation.busy} value={project.width} onChange={(width) => update({ width: width ?? 0 })} /></label>
                    <label>高度<InputNumber min={1} max={8192} disabled={operation.busy} value={project.height} onChange={(height) => update({ height: height ?? 0 })} /></label>
                </div>
                <Select aria-label="规划模型" placeholder="选择规划模型" disabled={operation.busy}
                    value={chosenPlanner?.id} onChange={setPlanner} options={planModels.map((item) => ({ value: item.id, label: item.label }))} />
                <Button disabled={operation.busy || !chosenPlanner || !project.brief.trim()} onClick={plan}>规划图层</Button>
                <Select aria-label="绘制模型" placeholder="选择绘制模型" disabled={operation.busy}
                    value={chosenModel?.id} onChange={setModel} options={imageModels.map((item) => ({ value: item.id, label: item.label }))} />
            </section>
            <section aria-label="合成预览" className="atelier-native-panel atelier-sketch-stage">
                <div className="atelier-native-toolbar">
                    <h2>设计预览</h2>
                    <span className="atelier-native-spacer" />
                    <Segmented<"source" | "composition" | "layer"> aria-label="草图预览模式" value={view} onChange={(mode) => {
                        setView(mode);
                        if (mode === "composition" && !preview) void operation.run("正在合成预览…", async (signal) => {
                            const result = await renderSketchPreview(project);
                            signal.throwIfAborted();
                            setPreview(result);
                        });
                    }} options={[
                        { value: "source", label: "草图" }, { value: "composition", label: "整屏试拼", disabled: operation.busy || !project.layers.some((item) => item.image) },
                        { value: "layer", label: "选中层", disabled: !layer },
                    ]} />
                </div>
                <LayeredPreview image={view === "composition" ? preview : view === "layer" ? layer?.image : project.source}
                    alt={view === "composition" ? "图层合成" : "当前素材"}
                    empty={view === "layer" ? "导入图层图片或绘制这个图层。" : view === "source" ? "上传界面线框图，或在左侧填写策划说明。" : "等待生成试拼图。"} />
                <div className="atelier-native-toolbar atelier-sketch-stage-actions">
                    <Button disabled={operation.busy || !chosenModel || !pending.length} onClick={() => paint(pending)}>开始逐层精绘</Button>
                    <Button type="primary" disabled={operation.busy || !accepted.length}
                        onClick={() => void operation.run("正在写入分层 PSD…", async (signal) =>
                            await exportSketchPsd(project, signal) === "saved" ? "分层 PSD 已导出。" : "")}>导出分层 PSD</Button>
                    <Button disabled={operation.busy || !accepted.length} onClick={() => void operation.run("正在准备 Unity 切图…", async (signal) => {
                        const source = await createSketchPsdFile(project);
                        const next = await inspectUiPsd(source, signal);
                        signal.throwIfAborted();
                        setUnity(next);
                    })}>转 Unity UI</Button>
                    {preview && <Button disabled={operation.busy} onClick={() => void operation.run("正在保存预览…", async (signal) => {
                        await exportGameToolFile({ name: `${project.title}-预览.png`, blob: preview }, { signal });
                    })}>下载预览</Button>}
                </div>
            </section>
            <section aria-label="图层编辑" className="atelier-native-panel atelier-sketch-review">
                <h2>分层与审图</h2>
                <div className="atelier-native-toolbar"><small>{project.layers.length} 个图层 · 已采用 {accepted.length}</small>
                    <Button size="small" disabled={operation.busy} onClick={appendLayer}>添加图层</Button></div>
                {project.layers.length > 0 ? <div className="atelier-native-layers atelier-sketch-layer-list">
                    {[...project.layers].reverse().map((item) =>
                        <button type="button" key={item.id} disabled={operation.busy} aria-pressed={item.id === selected} onClick={() => selectLayer(item.id)}>
                            <span>{item.name}</span><small>{reviewLabels[item.review]}</small>
                        </button>)}
                </div> : null}
                {layer ? <>
                    <label>名称<Input value={layer.name} disabled={operation.busy} onChange={(event) => changeLayer(layer.id, { name: event.target.value })} /></label>
                    <label>绘制说明<Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} value={layer.prompt} disabled={operation.busy}
                        onChange={(event) => changeLayer(layer.id, { prompt: event.target.value })} /></label>
                    <div className="atelier-native-fields">
                        <label>X<InputNumber value={layer.x} disabled={operation.busy} onChange={(x) => changeLayer(layer.id, { x: Math.round(x ?? 0) })} /></label>
                        <label>Y<InputNumber value={layer.y} disabled={operation.busy} onChange={(y) => changeLayer(layer.id, { y: Math.round(y ?? 0) })} /></label>
                    </div>
                    <div className="atelier-native-fields">
                        <label>不透明度<InputNumber min={0} max={100} value={Math.round(layer.opacity * 100)} disabled={operation.busy}
                            onChange={(opacity) => changeLayer(layer.id, { opacity: (opacity ?? 100) / 100 })} /></label>
                        <Checkbox checked={layer.visible} disabled={operation.busy} onChange={(event) => changeLayer(layer.id, { visible: event.target.checked })}>显示</Checkbox>
                    </div>
                    <FileButton label="导入图层图片" accept="image/*" disabled={operation.busy} onFile={(file) =>
                        void operation.run("正在读取图层…", async () => {
                            changeLayer(layer.id, await setSketchLayerImage(layer, file));
                            setView("layer");
                        })} />
                    <Button disabled={operation.busy || !chosenModel || !layer.prompt.trim()} onClick={() => paint([layer])}>绘制选定图层</Button>
                    <div className="atelier-native-toolbar">
                        <Button disabled={operation.busy} onClick={() => reorder(layer.id, 1)}>上移</Button>
                        <Button disabled={operation.busy} onClick={() => reorder(layer.id, -1)}>下移</Button>
                        <Button danger disabled={operation.busy} onClick={() => {
                            const layers = project.layers.filter((item) => item.id !== layer.id);
                            update({ layers });
                            setSelected(layers.at(-1)?.id ?? "");
                        }}>移除</Button>
                    </div>
                    {layer.image ? <>
                        <span><Tag>{reviewLabels[layer.review]}</Tag>版本 {layer.version}
                            {layer.approved && layer.review !== "approved" ? <small> · 已保留采用版 {layer.approved.version}</small> : null}</span>
                        <Input aria-label="审图意见" placeholder="审图意见" value={layer.reviewNote} disabled={operation.busy}
                            onChange={(event) => changeLayer(layer.id, { reviewNote: event.target.value })} />
                        <div className="atelier-native-toolbar">
                            <Button disabled={operation.busy} onClick={() => changeLayer(layer.id, { review: "approved" })}>采用此版</Button>
                            <Button disabled={operation.busy} onClick={() => changeLayer(layer.id, { review: "changes" })}>退回修改</Button>
                        </div>
                    </> : null}
                </> : <p>选择图层后导入、绘制或审图。</p>}
            </section>
        </div>
        {operation.error && <p className="tools-error" role="alert">{operation.error}</p>}
        {operation.message && <p role="status">{operation.message}</p>}
    </div>;
}
