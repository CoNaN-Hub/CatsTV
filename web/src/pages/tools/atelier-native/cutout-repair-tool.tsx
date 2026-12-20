import { Button, Checkbox, Input, Segmented, Select } from "antd";
import { Upload } from "lucide-react";
import { useState } from "react";
import { AppModal } from "@/components/ui/product/app-modal";
import type { ToolSource } from "../tools-ai-contract";
import { readArtworkSource, type ArtworkSource } from "./artwork-layers";
import { recognizeTargets, repairTargets, type RepairStep } from "./cutout-repair";
import { backgroundKey, cutoutProgress, resultKey, type CutoutResult } from "./cutout-progress";
import { CutoutStage } from "./cutout-repair-stage";
import { newTarget, type Box, type Target } from "./cutout-repair-targets";
import { LayerEditor } from "./layer-editor";
import { FileButton, useInitialLayeredImage, useLayeredModel, useLayeredToolOperation } from "./layered-tool-common";
import type { RasterLayer } from "./psd-project";
import "./cutout-repair.css";

type Confirmation = { title: string; detail: string; accept?: string; action: () => void };
type Props = { projectId?: string; initialSource?: ToolSource };

export function CutoutRepairTool({ projectId, initialSource }: Props) {
    const [source, setSource] = useState<ArtworkSource>();
    const [targets, setTargets] = useState<Target[]>([]);
    const [selected, setSelected] = useState("");
    const [layers, setLayers] = useState<RasterLayer[]>([]);
    const [view, setView] = useState<"source" | "layers">("source");
    const [confirm, setConfirm] = useState<Confirmation>();
    const [progress, setProgress] = useState("");
    const [withBackground, setWithBackground] = useState(false);
    const [latest, setLatest] = useState(new Map<string, CutoutResult>());
    const operation = useLayeredToolOperation();
    const { busy } = operation;
    const planner = useLayeredModel("text", true);
    const painter = useLayeredModel("image", true);
    const current = targets.find(item => item.id === selected);
    const included = targets.filter(item => item.included);
    const batch: RepairStep[] = included.map(target => ({ mode: target.complete ? "complete" : "extract", target }));
    const background: RepairStep = { mode: "background", targets: included };
    if (withBackground && included.length) batch.push(background);

    const scope = JSON.stringify([projectId, source?.uploadKey, painter.model?.id]);
    const { masks, remaining } = cutoutProgress(scope, batch, latest, layers);
    const resume = remaining.length > 0 && remaining.length < batch.length;
    const pending = resume ? remaining : batch;

    async function load(file: File, signal: AbortSignal, incoming?: ToolSource) {
        const next = await readArtworkSource(file, signal, incoming);
        signal.throwIfAborted();
        setSource(next);
        setTargets([]);
        setSelected("");
        setLayers([]);
        setView("source");
        setWithBackground(false);
        setLatest(new Map());
    }

    const overrideSource = useInitialLayeredImage(initialSource, load, operation.setError);
    function accept(file: File) {
        const action = () => {
            overrideSource();
            void operation.run("正在读取图片…", signal => load(file, signal));
        };
        if (!targets.length && !layers.length) return action();
        setConfirm({ title: "更换原图？", detail: "更换后将清空当前目标框和图层，请先导出需要保留的结果。", accept: "确认更换", action });
    }

    function add(box: Box) {
        const target = newTarget(box, `目标 ${targets.length + 1}`);
        setTargets(list => [...list, target]);
        setSelected(target.id);
        setView("source");
    }

    function update(id: string, patch: Partial<Target>) {
        setTargets(list => list.map(target => target.id === id ? { ...target, ...patch } : target));
    }

    function remove() {
        const next = targets.filter(item => item.id !== selected);
        setTargets(next);
        setSelected(next[0]?.id ?? "");
    }

    function analyze(target?: Target) {
        const model = planner.model;
        if (!source || !model || busy) return;
        setConfirm({
            title: target ? "识别当前目标？" : "识别整图？",
            detail: `将原图发送给 ${model.label}，提交 1 次识图任务，可能按渠道计费。` +
                (target ? "只更新当前框的名称和遮挡说明。" : "识别成功后替换当前目标框，保留已生成图层。"),
            action: () => void operation.run("正在识别目标与遮挡关系…", async signal => {
                const plan = await recognizeTargets({ source, model, projectId, signal }, target);
                signal.throwIfAborted();
                if (target) update(target.id, plan[0]);
                else setTargets(plan);
                setSelected(plan[0].id);
                setView("source");
                return `已识别 ${plan.length} 个目标，请核对框选位置与遮挡说明。`;
            }),
        });
    }

    function receive(step: RepairStep, layer: RasterLayer, results: Map<string, RasterLayer>) {
        const id = step.mode === "background" ? "background" : step.target.id;
        const key = step.mode === "background" ? backgroundKey(scope, step.targets, results) : resultKey(scope, step.target, step.mode);
        const previous = latest.get(id)?.layer.id;
        setLatest(saved => new Map(saved).set(id, { key, layer }));
        setLayers(list => {
            const next = list.map(item => item.id === previous ? { ...item, visible: false } : item);
            const index = next.findIndex(item => item.id === previous);
            // A retouched or previously missing back layer belongs behind later foregrounds.
            const above = targets.slice(targets.findIndex(item => item.id === id) + 1);
            const higher = next.findIndex(item => above.some(t => latest.get(t.id)?.layer.id === item.id));
            const at = index >= 0 ? index + 1 : higher >= 0 ? higher : list.length;
            next.splice(id === "background" ? 0 : at, 0, layer);
            return next;
        });
        setView("layers");
    }

    function run(steps: RepairStep[], continuing = false) {
        const model = painter.model;
        if (!source || !model || !steps.length || busy) return;
        const summary = steps.map(step => step.mode === "background" ? "补背景" :
            (step.mode === "complete" ? "补全" : "提取") + "「" + step.target.name + "」").join("、");
        setConfirm({
            title: `提交 ${steps.length} 次图像任务？`,
            detail: (continuing ? `保留已完成的 ${batch.length - steps.length} 个图层。` : "") + `将原图发送给 ${model.label}，依次执行${summary}。每次任务都可能计费，停止等待后已发送的任务仍可能计费。重做会隐藏并保留上一版。`,
            action: () => void operation.run("正在准备图片…", async signal => {
                try {
                    // Old revisions remain editable, but a requested redo must finish again
                    // before it can count toward the current batch.
                    setLatest(saved => {
                        const next = new Map(saved);
                        for (const step of steps) {
                            const id = step.mode === "background" ? "background" : step.target.id;
                            const previous = next.get(id);
                            if (previous) next.set(id, { ...previous, key: "" });
                        }
                        return next;
                    });
                    const results = new Map(masks);
                    await repairTargets({ source, model, projectId, signal }, steps, setProgress, results,
                        (step, layer) => receive(step, layer, results));
                    return `已添加 ${steps.length} 个图层。`;
                } finally { setProgress(""); }
            }),
        });
    }

    const anyInvalid = !included.length || included.some(target => !target.name.trim());
    const noPainter = !source || busy || !painter.model;
    const upload = <FileButton primary={!source} label={source ? "更换原图" : "上传图片"} disabled={busy}
        accept="image/png,image/jpeg,image/webp" onFile={accept} />;

    return <div className="atelier-native-workbench atelier-cutout">
        <div className="cutout-layout">
            <section className="atelier-native-panel cutout-stage" aria-label="抠补图片预览">
                {source ? <>
                    <div className="atelier-native-toolbar">
                        <Segmented<"source" | "layers"> value={view} onChange={setView} options={[
                            { value: "source", label: "原图与框选" },
                            { value: "layers", label: "合成与图层", disabled: !layers.length },
                        ]} />
                        <span className="atelier-native-spacer" />
                        {upload}
                    </div>
                    {view === "source" || !layers.length ? <>
                        <CutoutStage source={source} targets={targets} selected={selected} disabled={busy}
                            onAdd={add} onAdjust={(id, box) => update(id, { box })} onSelect={setSelected} />
                        <small>拖动空白处新增框，按住 Shift 可在框内新增。拖动框或四角调整位置和大小。方向键微调，Shift + 方向键缩放。</small>
                    </> : <div className="cutout-editor">
                        <LayerEditor source={source} layers={layers} onChange={setLayers} projectId={projectId} disabled={busy} toolId="cutout-repair" />
                    </div>}
                </> : <div className="atelier-native-drop">
                    <Upload size={24} aria-hidden />
                    <h2>选择一张图片</h2>
                    <p>手动框选或识别目标，提取透明图层，补齐遮挡或修复背景。</p>
                    {upload}
                    <small>PNG、JPEG 或 WebP</small>
                </div>}
            </section>
            <section className="atelier-native-panel cutout-settings" aria-label="抠补设置">
                <div className="atelier-native-toolbar">
                    <h2>目标</h2>
                    <small>{targets.length}</small>
                    <span className="atelier-native-spacer" />
                    <Button disabled={!source || busy} onClick={() => add([200, 200, 800, 800])}>增加目标框</Button>
                </div>
                <label>识图模型（可选）
                    <Select aria-label="识图模型" {...planner.picker} disabled={busy || !planner.picker.options.length} />
                </label>
                <div className="atelier-native-toolbar">
                    <Button disabled={!source || !planner.model || busy} onClick={() => analyze()}>识别整图 · 1 次</Button>
                    <Button disabled={!current || !planner.model || busy} onClick={() => analyze(current)}>识别当前 · 1 次</Button>
                </div>
                {current && <>
                    <div className="atelier-native-layers cutout-targets" aria-label="目标列表">
                        {targets.map((item, index) => <div className="atelier-native-layer-row" key={item.id}>
                            <Checkbox aria-label={`参与抠补 ${item.name}`} checked={item.included} disabled={busy}
                                onChange={event => update(item.id, { included: event.target.checked })} />
                            <button type="button" aria-pressed={item.id === selected} disabled={busy}
                                onClick={() => { setSelected(item.id); setView("source"); }}>
                                <span>{index + 1}. {item.name || "未命名"}</span>
                                <small>{item.complete ? "补全" : "提取"}</small>
                            </button>
                        </div>)}
                    </div>
                    <label>目标名称
                        <Input aria-label="目标名称" disabled={busy} value={current.name} maxLength={80}
                            onChange={event => update(selected, { name: event.target.value })} />
                    </label>
                    <label>遮挡关系与补充要求
                        <Input.TextArea aria-label="遮挡关系与补充要求" disabled={busy} value={current.occlusion}
                            placeholder="例如，人物左手被花束挡住，保留袖口花纹" autoSize={{ minRows: 2, maxRows: 5 }}
                            maxLength={400} onChange={event => update(selected, { occlusion: event.target.value })} />
                    </label>
                    <div className="atelier-native-toolbar">
                        <Checkbox disabled={busy} checked={current.complete} onChange={event => update(selected, { complete: event.target.checked })}>
                            批量时补全此目标
                        </Checkbox>
                        <span className="atelier-native-spacer" />
                        <Button size="small" disabled={busy} onClick={remove}>移除目标框</Button>
                    </div>
                </>}
                <label>绘图模型
                    <Select aria-label="绘图模型" {...painter.picker} disabled={busy || !painter.picker.options.length} />
                </label>
                <div className="atelier-native-toolbar">
                    <Button disabled={noPainter || !current?.name.trim()} onClick={() => current && run([{ mode: "extract", target: current }])}>提取当前 · 1 次</Button>
                    <Button disabled={noPainter || !current?.name.trim()} onClick={() => current && run([{ mode: "complete", target: current }])}>补全当前 · 1 次</Button>
                </div>
                <small>提取保留框内可见的原图像素。补全会重新绘制整个目标，补出被遮挡的部分。</small>
                <div className="atelier-native-toolbar">
                    <Checkbox disabled={busy} checked={withBackground} onChange={event => setWithBackground(event.target.checked)}>同时补背景</Checkbox>
                    <Button disabled={noPainter || anyInvalid} onClick={() => run([background])}>仅补背景 · 1 次</Button>
                </div>
                <small>补背景沿已生成的目标轮廓向外柔和过渡。没有匹配图层时按目标框过渡。</small>
                <Button type="primary" disabled={noPainter || anyInvalid} onClick={() => run(pending, resume)}>
                    {resume ? "继续未完成任务" : batch.length && !remaining.length ? "重做勾选目标" : "处理勾选目标"}{pending.length ? ` · ${pending.length} 次` : ""}
                </Button>
                {busy && <Button onClick={operation.cancel}>停止等待</Button>}
                {operation.error && <p className="tools-error" role="alert">{operation.error}</p>}
                {(progress || operation.message) && <p role="status">{progress || operation.message}</p>}
            </section>
        </div>
        <AppModal open={!!confirm} title={confirm?.title} onCancel={() => setConfirm(undefined)}
            okText={confirm?.accept ?? "确认提交"} cancelText="取消" scrollBody
            onOk={() => { setConfirm(undefined); confirm?.action(); }}>
            <p>{confirm?.detail}</p>
        </AppModal>
    </div>;
}
