import { Button, Checkbox, Input, InputNumber, Segmented, Select } from "antd";
import { ArrowDown, ArrowUp, Eye, EyeOff, GripVertical, Lock, LockOpen, Redo2, Trash2, Undo2 } from "lucide-react";
import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { AppModal } from "@/components/ui/product/app-modal";
import { createAtelierResultSaver } from "../atelier/transfer";
import { toolCanvasResultPath } from "../tools-delivery";
import { type ArtworkSource, checkedElements } from "./artwork-layers";
import { depthActionCount, processDepthLayer, type DepthAction } from "./depth-actions";
import { maxLayerWidth } from "./sketch-project";
import { DepthStage } from "./depth-stage";
import { exportLayerDocument, mergePlacedLayers, type LayerOutput } from "./layer-files";
import { useBlobPreview, useLayeredModel, useLayeredToolOperation } from "./layered-tool-common";
import type { RasterLayer } from "./psd-project";
import "./layer-editor.css";

type EditorProps = {
    source: ArtworkSource;
    layers: RasterLayer[];
    onChange: (layers: RasterLayer[]) => void;
    projectId?: string;
    disabled: boolean;
    toolId: "cutout-repair" | "image-extract";
};
type Snapshot = { layers: RasterLayer[]; selected: string[]; locked: string[] };
const labels = { split: "再次拆分", edit: "AI 改图", upscale: "高清放大" };
const historyLimit = 20;

function Thumbnail({ layer }: { layer: RasterLayer }) {
    const url = useBlobPreview(layer.image);
    return url && <img src={url} alt="" draggable={false} />;
}

function LayerCommand({ layer, action, projectId, onCancel, onCommit }: {
    layer: RasterLayer; action: DepthAction; projectId?: string;
    onCancel: () => void; onCommit: (next: RasterLayer[]) => void;
}) {
    const { model, picker } = useLayeredModel("image", true);
    const [text, setText] = useState("");
    const [progress, setProgress] = useState("");
    const operation = useLayeredToolOperation();
    let elements: string[] = [];
    let problem = "";
    if (action === "split") {
        try {
            elements = checkedElements(text.split(/\r?\n/).map(item => item.trim()).filter(Boolean));
        } catch (error) { problem = (error as Error).message; }
    }
    const count = model ? depthActionCount(action, model, elements) : 0;
    const ready = !!model && count > 0 && !problem && (action !== "edit" || !!text.trim());
    const close = () => { if (operation.busy) operation.cancel(); else onCancel(); };
    function submit() {
        if (!ready || !model) return;
        void operation.run("", async signal => {
            try {
                const result = await processDepthLayer({ action, layer, model, projectId, signal, prompt: text, elements, onProgress: setProgress });
                signal.throwIfAborted();
                onCommit(result);
            } finally { setProgress(""); }
        });
    }
    return <AppModal open title={labels[action] + " · " + layer.name} onCancel={close} onOk={submit}
        okText="确认提交" cancelText={operation.busy ? "停止等待" : "取消"}
        okButtonProps={{ disabled: !ready, loading: operation.busy }}>
        <div className="layer-command">
            <label>处理模型<Select {...picker} aria-label="处理模型" disabled={operation.busy} /></label>
            <label>{action === "split" ? "要继续拆出的元素" : action === "edit" ? "图层修改要求" : "细节要求（可选）"}
                <Input.TextArea value={text} rows={3} disabled={operation.busy} onChange={event => setText(event.target.value)}
                    aria-label="单层要求" placeholder={action === "split"
                        ? "每行一个元素" + (model?.supportsImageLayers ? "，留空自动拆分" : "，其余像素保留为单独一层")
                        : action === "edit" ? "例如，把车身改成深蓝色" : "保持图层位置，单层 PNG 保留高清像素"} />
            </label>
            {problem && <p role="alert" className="tools-error">{problem}</p>}
            {count > 0 && !problem && <p>仅发送选中图层，提交 {count} 次图像任务。费用按渠道计算，停止等待后已提交的任务仍可能计费。</p>}
            {progress && <p role="status">{progress}</p>}
            {operation.error && <p role="alert" className="tools-error">{operation.error}</p>}
        </div>
    </AppModal>;
}

function LayerName({ layer, disabled, change }: { layer: RasterLayer; disabled: boolean; change: (value: string) => void }) {
    const [name, setName] = useState(layer.name);
    return <Input aria-label="图层名称" disabled={disabled} maxLength={100} value={name}
        onChange={event => setName(event.target.value)} onPressEnter={event => event.currentTarget.blur()}
        onBlur={() => {
            const next = name.trim() || layer.name;
            if (next !== layer.name) change(next);
            setName(next);
        }} />;
}

export function LayerEditor({ source, layers, onChange, projectId, disabled, toolId }: EditorProps) {
    const [view, setView] = useState(toolId === "image-extract" ? "3D" : "2D");
    const [selection, setSelection] = useState<string[]>([]);
    const [locked, setLocked] = useState<string[]>([]);
    const [past, setPast] = useState<Snapshot[]>([]);
    const [future, setFuture] = useState<Snapshot[]>([]);
    const [command, setCommand] = useState<DepthAction>();
    const dragLayer = useRef("");
    const navigate = useNavigate();
    const [saveResults] = useState(createAtelierResultSaver);
    const operation = useLayeredToolOperation();
    const busy = disabled || operation.busy || !!command;
    const valid = selection.filter(id => layers.some(layer => layer.id === id));
    const selected = valid.length ? valid : [layers.findLast(layer => layer.visible) ?? layers.at(-1)].flatMap(l => l ? [l.id] : []);
    const chosen = layers.filter(l => selected.includes(l.id));
    const current = chosen.length === 1 ? chosen[0] : undefined;
    const index = current ? layers.indexOf(current) : -1;
    const editable = !busy && !selected.some(id => locked.includes(id));
    const snapshot = { layers, selected, locked };
    function apply(next: Snapshot) {
        operation.clearFeedback();
        setSelection(next.selected);
        setLocked(next.locked);
        onChange(next.layers);
    }
    function commit(next: RasterLayer[], ids = selected, locks = locked) {
        setPast(items => [...items.slice(1 - historyLimit), snapshot]);
        setFuture([]);
        apply({ layers: next, selected: ids, locked: locks.filter(id => next.some(l => l.id === id)) });
    }
    function undo(redo = false) {
        const stack = redo ? future : past;
        const previous = stack.at(-1);
        if (!previous || busy) return;
        (redo ? setPast : setFuture)(items => [...items, snapshot]);
        (redo ? setFuture : setPast)(stack.slice(0, -1));
        apply(previous);
    }
    function select(id: string, additive: boolean) {
        if (busy) return;
        if (!additive) setSelection([id]);
        else if (!selected.includes(id)) setSelection([...selected, id]);
        else if (selected.length > 1) setSelection(selected.filter(item => item !== id));
    }
    function change(id: string, patch: Partial<RasterLayer>) {
        if (busy || (locked.includes(id) && patch.visible == null)) return;
        commit(layers.map(l => l.id === id ? { ...l, ...patch } : l), [id]);
    }
    function reorder(from: number, to: number) {
        const moved = layers[from];
        if (busy || !moved || locked.includes(moved.id) || !layers[to] || from === to) return;
        const next = [...layers];
        next.splice(from, 1);
        next.splice(to, 0, moved);
        commit(next, [moved.id]);
    }
    function merge() {
        if (!editable || chosen.length < 2 || chosen.some(layer => !layer.visible)) return;
        void operation.run("正在合并…", async signal => {
            const merged = await mergePlacedLayers(source, chosen, signal);
            commit(layers.flatMap(l => l === chosen.at(-1) ? [merged] : chosen.includes(l) ? [] : [l]), [merged.id]);
            return "已合并到所选图层的最上方。";
        });
    }
    function deliver(format: LayerOutput) {
        if (busy) return;
        void operation.run("正在准备图层…", async signal => {
            const result = await exportLayerDocument(source, layers, current, format, signal, async files => {
                if (!projectId) return;
                const assets = await saveResults(files);
                signal.throwIfAborted();
                navigate(toolCanvasResultPath(projectId, assets));
            });
            return result === "saved" ? "已导出。" : "";
        });
    }
    const displayable = layers.some(l => l.visible);
    return <div className="layer-editor">
        <div className="layer-editor-layout">
            <section className="layer-editor-main">
                <div className="atelier-native-toolbar">
                    <Segmented value={view} onChange={setView} options={[{ value: "2D", label: "2D 视图" }, { value: "3D", label: "3D 展开" }]} />
                    <span className="atelier-native-spacer" />
                    <Button size="small" aria-label="撤销" title="撤销" icon={<Undo2 size={15} />} onClick={() => undo()} disabled={busy || !past.length} />
                    <Button size="small" aria-label="重做" title="重做" icon={<Redo2 size={15} />} onClick={() => undo(true)} disabled={busy || !future.length} />
                </div>
                <DepthStage width={source.width} height={source.height} layers={layers} selected={selected} locked={locked}
                    onSelect={select} onMove={(id, x, y) => change(id, { x: Math.round(x), y: Math.round(y) })} depth={view === "3D"} disabled={busy} />
                <div className="atelier-native-toolbar">
                    <Button onClick={() => deliver("psd")} disabled={busy || !layers.length}>导出分层 PSD</Button>
                    <Button onClick={() => deliver("zip")} disabled={busy || !layers.length}>导出 PNG 包</Button>
                    <Button onClick={() => deliver("composite")} disabled={busy || !displayable}>导出合成图</Button>
                    {projectId && <Button onClick={() => deliver("canvas")} disabled={busy || !displayable}>发送可见层到画布</Button>}
                </div>
                {operation.error && <p className="tools-error" role="alert">{operation.error}</p>}
                {operation.message && <small role="status">{operation.message}</small>}
            </section>
            <section className="layer-editor-side">
                <div className="atelier-native-toolbar">
                    <strong>图层 · {layers.length}</strong><span className="atelier-native-spacer" />
                    <Button size="small" disabled={!editable || chosen.length < 2 || chosen.some(layer => !layer.visible)} onClick={merge}>合并所选</Button>
                </div>
                <div className="layer-editor-list" aria-label="图层列表">
                    {[...layers].reverse().map((layer, i) => {
                        const fixed = locked.includes(layer.id);
                        const chosen = selected.includes(layer.id);
                        return <div key={layer.id} data-selected={chosen} className="layer-editor-row" draggable={!fixed && !busy}
                            onDragStart={event => { dragLayer.current = layer.id; event.dataTransfer.setData("text/plain", layer.name); }}
                            onDragEnd={() => { dragLayer.current = ""; }}
                            onDragOver={event => { if (dragLayer.current) event.preventDefault(); }}
                            onDrop={event => {
                                event.preventDefault();
                                reorder(layers.findIndex(l => l.id === dragLayer.current), layers.length - 1 - i);
                                dragLayer.current = "";
                            }}>
                            <GripVertical size={14} aria-hidden />
                            <Checkbox aria-label={"多选" + layer.name} checked={chosen} disabled={busy} onChange={() => select(layer.id, true)} />
                            <button className="layer-select" type="button" aria-pressed={chosen} disabled={busy} title={layer.name}
                                onClick={e => select(layer.id, e.ctrlKey || e.metaKey || e.shiftKey)}>
                                <Thumbnail layer={layer} /><span>{layer.name}</span>
                            </button>
                            <button type="button" disabled={busy} aria-label={"显示" + layer.name} aria-pressed={layer.visible}
                                title={layer.visible ? "隐藏" : "显示"} onClick={() => change(layer.id, { visible: !layer.visible })}>
                                {layer.visible ? <Eye size={15} /> : <EyeOff size={15} />}
                            </button>
                            <button type="button" aria-label={"锁定" + layer.name} aria-pressed={fixed} title={fixed ? "解锁" : "锁定"}
                                disabled={busy} onClick={() => commit(layers, selected, fixed ? locked.filter(id => id !== layer.id) : [...locked, layer.id])}>
                                {fixed ? <Lock size={14} /> : <LockOpen size={14} />}
                            </button>
                        </div>;
                    })}
                </div>
                {current ? <>
                    <div className="layer-editor-actions">
                        <LayerName key={current.id + current.name} layer={current} disabled={!editable} change={name => change(current.id, { name })} />
                        <Button size="small" aria-label="上移图层" disabled={!editable || index === layers.length - 1} onClick={() => reorder(index, index + 1)} icon={<ArrowUp size={14} />} />
                        <Button size="small" aria-label="下移图层" disabled={!editable || index < 1} onClick={() => reorder(index, index - 1)} icon={<ArrowDown size={14} />} />
                        <Button size="small" aria-label="删除图层" disabled={!editable || layers.length === 1}
                            onClick={() => commit(layers.filter(l => l !== current), [])} icon={<Trash2 size={14} />} />
                    </div>
                    <div className="atelier-native-fields">
                        <label>不透明度<InputNumber aria-label="不透明度" min={0} max={100} precision={0} suffix="%" disabled={!editable}
                            value={Math.round(current.opacity * 100)} onChange={v => v !== null && change(current.id, { opacity: v / 100 })} /></label>
                        <label>宽度<InputNumber aria-label="宽度" min={1} precision={0} suffix="px" disabled={!editable}
                            value={current.width} max={maxLayerWidth(current.width / current.height)}
                            onChange={v => v && v > 0 && change(current.id, { width: v, height: Math.max(1, Math.round(v * current.height / current.width)) })} /></label>
                    </div>
                    <div className="atelier-native-toolbar">
                        {toolId === "image-extract" && (Object.keys(labels) as DepthAction[]).map(action =>
                            <Button key={action} size="small" disabled={!editable} onClick={() => setCommand(action)}>{labels[action]}</Button>)}
                        <Button size="small" disabled={busy} onClick={() => deliver("single")}>导出单层 PNG</Button>
                    </div>
                </> : <small>已选 {chosen.length} 层。合并后使用最上方所选层的位置，隐藏或锁定的图层不能合并。</small>}
            </section>
        </div>
        {command && current && <LayerCommand action={command} layer={current} projectId={projectId} onCancel={() => setCommand(undefined)}
            onCommit={next => {
                commit(layers.flatMap(l => l === current ? next : [l]), [next.at(-1)!.id]);
                setCommand(undefined);
            }} />}
    </div>;
}
