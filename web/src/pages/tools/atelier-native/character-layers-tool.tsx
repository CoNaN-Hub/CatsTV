import { Button, Checkbox, Input, Segmented, Select, Tag } from "antd";
import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { createClientId } from "@/lib/client-id";
import { uploadResourceFile } from "@/services/api/resources";
import {
    cancelAtelierGeneration, listAtelierModels, readAtelierGeneration, submitAtelierGeneration,
} from "../atelier-ai/bridge";
import {
    characterPartPrompt, characterParts, exportCharacterLayers, extractCharacterMask,
    normalizeGeneratedCharacterLayer, type Backdrop, type CharacterPartKey, type CharacterPartLayer,
} from "./character-layers";
import { createAtelierResultSaver } from "../atelier/transfer";
import { toolCanvasResultPath } from "../tools-delivery";
import type { ToolSource } from "../tools-ai-contract";
import { exportGameToolFile } from "./game-tool-delivery";
import { FileButton, LayeredPreview, useInitialLayeredImage, useLayeredToolOperation } from "./layered-tool-common";
import { canvasPng, renderLayerComposition } from "./psd-project";
import { assertSketchSize } from "./sketch-project";

const labels = Object.fromEntries(characterParts) as Record<CharacterPartKey, string>;
const order = new Map<string, number>(characterParts.map(([id], index) => [id, index]));

function nearestRatio(ratios: string[], width: number, height: number) {
    const target = width / height;
    const options = ratios.flatMap((value) => {
        const [x, y] = value.split(":").map(Number);
        return x > 0 && y > 0 ? [{ value, error: Math.abs(Math.log(x / y / target)) }] : [];
    });
    return options.sort((a, b) => a.error - b.error)[0]?.value;
}

export function CharacterLayersTool({ projectId, initialSource }: { projectId?: string; initialSource?: ToolSource }) {
    const navigate = useNavigate();
    const [saver] = useState(createAtelierResultSaver);
    const [source, setSource] = useState<{
        file: File; width: number; height: number; uploadKey: string; resourceId?: string;
    }>();
    const [parts, setParts] = useState<CharacterPartKey[]>(["back-hair", "face", "front-hair", "upper-clothing"]);
    const [selected, setSelected] = useState<CharacterPartKey>("face");
    const [layers, setLayers] = useState<CharacterPartLayer[]>([]);
    const [preview, setPreview] = useState<Blob>();
    const [view, setView] = useState<"source" | "composition" | "part">("source");
    const [backdrop, setBackdrop] = useState<Backdrop>("green");
    const [detail, setDetail] = useState("");
    const [model, setModel] = useState("");
    const runningTask = useRef<string | undefined>(undefined);
    const operation = useLayeredToolOperation();
    const models = listAtelierModels("image").filter((item) => item.supportsImageReference);
    const selectedModel = models.find((item) => item.id === model) ?? models.find((item) => item.preferred) ?? models[0];
    const selectedLayer = layers.find((layer) => layer.id === selected);
    const missing = parts.filter((part) => !layers.some((layer) => layer.id === part));
    const rankedParts = [
        ...layers.slice().reverse().map(({ id }) => [id as CharacterPartKey, labels[id as CharacterPartKey]] as const),
        ...characterParts.slice().reverse().filter(([id]) => !layers.some((layer) => layer.id === id)),
    ];

    const overrideInitialSource = useInitialLayeredImage(initialSource,
        (file, signal, incoming) => loadSource(file, signal, incoming.resourceId), operation.setError);

    async function loadSource(file: File, signal: AbortSignal, resourceId?: string) {
        const bitmap = await createImageBitmap(file);
        const { width, height } = bitmap;
        bitmap.close();
        assertSketchSize(width, height);
        signal.throwIfAborted();
        setSource({ file, width, height, resourceId, uploadKey: `see-through-source:${createClientId()}` });
        setLayers([]);
        setView("source");
        setPreview(undefined);
        return `已读取 ${width} × ${height} 的角色原图。`;
    }

    function accept(file: File) {
        overrideInitialSource();
        void operation.run("正在读取角色原图…", (signal) => loadSource(file, signal));
    }

    function savePart(part: CharacterPartKey, output: Omit<CharacterPartLayer, "id" | "name" | "opacity" | "visible">) {
        const next = { ...output, id: part, name: labels[part], opacity: 1, visible: true };
        setLayers((previous) => {
            const existing = previous.find((item) => item.id === part);
            if (existing) return previous.map((item) => item.id === part ? { ...next, visible: item.visible } : item);
            const rank = order.get(part) ?? 0;
            const after = previous.findIndex((item) => (order.get(item.id) ?? 0) > rank);
            if (after === -1) return [...previous, next];
            return [...previous.slice(0, after), next, ...previous.slice(after)];
        });
        setSelected(part);
        setView("part");
        setPreview(undefined);
    }

    function movePart(part: CharacterPartKey, delta: number) {
        setLayers((previous) => {
            const index = previous.findIndex((item) => item.id === part);
            const target = index + delta;
            if (index < 0 || target < 0 || target >= previous.length) return previous;
            const reordered = [...previous];
            const [partLayer] = reordered.splice(index, 1);
            reordered.splice(target, 0, partLayer);
            return reordered;
        });
        setPreview(undefined);
    }

    function applyMask(file: File) {
        if (!source) return;
        void operation.run("正在应用部件蒙版…", async (signal) => {
            const result = await extractCharacterMask(source.file, file);
            signal.throwIfAborted();
            savePart(selected, { ...result, source: "mask" });
            return `已从原图提取${labels[selected]}。`;
        });
    }

    function generate(requestedParts: CharacterPartKey[]) {
        if (!source || !selectedModel || !requestedParts.length) return;
        void operation.run(`正在提取 ${requestedParts.length} 个角色部件…`, async (signal) => {
            const { width, height, file, uploadKey } = source;
            const resourceId = source.resourceId ?? (await uploadResourceFile(file, "image", {
                fileName: file.name, width, height, idempotencyKey: uploadKey,
            }, undefined, signal)).id;
            signal.throwIfAborted();
            setSource((previous) => previous?.uploadKey === uploadKey ? { ...previous, resourceId } : previous);
            for (const part of requestedParts) {
                signal.throwIfAborted();
                const task = await submitAtelierGeneration({
                    toolId: "see-through", mode: "image", model: selectedModel.id, images: [{ resourceId, name: file.name, width, height }],
                    prompt: characterPartPrompt(labels[part], width, height, backdrop, detail),
                    options: { count: 1, aspectRatio: nearestRatio(selectedModel.ratios, width, height) },
                }, { projectId, signal });
                runningTask.current = task.id;
                try {
                    const result = await readAtelierGeneration(task.id, { projectId, signal });
                    const image = result.images[0];
                    let blob = image?.blob;
                    if (!blob && image?.url.startsWith("data:image/")) {
                        const response = await fetch(image.url, { signal });
                        if (response.ok) blob = await response.blob();
                    }
                    if (!blob) throw new Error(`无法读取${labels[part]}的生成结果。`);
                    const output = await normalizeGeneratedCharacterLayer(blob, width, height, backdrop);
                    signal.throwIfAborted();
                    savePart(part, { ...output, source: "generation", taskId: task.id });
                } catch (error) {
                    signal.throwIfAborted();
                    throw new Error(`${labels[part]}：${error instanceof Error ? error.message : "提取失败"}`);
                } finally { runningTask.current = undefined; }
            }
            return `已提取 ${requestedParts.length} 个角色部件。`;
        });
    }

    function stop() {
        const taskId = runningTask.current;
        operation.cancel();
        if (taskId) void cancelAtelierGeneration(taskId, { projectId }).catch((reason: unknown) =>
            operation.setError(reason instanceof Error ? reason.message : "无法取消生成任务。"));
    }

    function exportAll(format: "psd" | "zip") {
        if (!source) return;
        void operation.run("正在打包角色图层…", async (signal) => {
            const name = source.file.name.replace(/\.[^.]+$/, "");
            const saved = await exportCharacterLayers(name, source.width, source.height, layers, format, signal);
            return saved === "saved" ? "角色图层已导出。" : "";
        });
    }

    function showComposition() {
        if (!source) return;
        setView("composition");
        void operation.run("正在合成图层…", async (signal) => {
            const composite = await renderLayerComposition(source.width, source.height, layers);
            const next = await canvasPng(composite.canvas);
            signal.throwIfAborted();
            setPreview(next);
        });
    }

    function sendLayers() {
        if (!projectId) return;
        void operation.run("正在发送可见图层…", async (signal) => {
            const files = layers.flatMap((item) => item.visible && item.image
                ? [new File([item.image], `${item.name}.png`, { type: "image/png" })] : []);
            signal.throwIfAborted();
            navigate(toolCanvasResultPath(projectId, await saver(files)));
        });
    }

    return <div className="atelier-native-workbench atelier-character">
        <div className="atelier-character-editor">
            <section className="atelier-native-panel atelier-character-stage" aria-label="角色分层预览">
                <div className="atelier-native-toolbar">
                    <h2>角色预览</h2><span className="atelier-native-spacer" />
                    <Segmented<"source" | "composition" | "part"> aria-label="角色分层预览模式"
                        value={view} onChange={(next) => next === "composition" ? showComposition() : setView(next)}
                        options={[
                            { value: "source", label: "原图" },
                            { value: "composition", label: "叠加预览", disabled: !layers.length || operation.busy },
                            { value: "part", label: "单层", disabled: !selectedLayer },
                        ]} />
                </div>
                <div onDragOver={(event) => event.preventDefault()} onDrop={(event) => {
                    event.preventDefault();
                    const file = event.dataTransfer.files[0];
                    if (file) accept(file);
                }}>
                    <LayeredPreview image={view === "composition" ? preview : view === "part" ? selectedLayer?.image : source?.file}
                        alt={view === "composition" ? "角色合成" : view === "part" ? (selectedLayer?.name ?? "角色部件") : "角色原图"}
                        empty={view === "composition" ? "正在合成角色图层。" : "将角色图拖到这里，或上传一张图片。"} />
                </div>
                <div className="atelier-native-toolbar">
                    <FileButton label="导入角色图" accept="image/*" disabled={operation.busy} onFile={accept} />
                    {source && <small>{source.width} × {source.height}</small>}
                    <span className="atelier-native-spacer" />
                    <Button disabled={!layers.length || operation.busy} onClick={() => exportAll("zip")}>导出 PNG 部件包</Button>
                    <Button type="primary" disabled={!layers.length || operation.busy} onClick={() => exportAll("psd")}>导出分层 PSD</Button>
                    {projectId && <Button disabled={operation.busy || !layers.some((item) => item.visible && item.image)} onClick={sendLayers}>发送可见层到画布</Button>}
                </div>
            </section>
            <section className="atelier-native-panel atelier-character-parts" aria-label="选择角色部件">
                <div className="atelier-native-toolbar"><h2>角色部件</h2><small>{layers.length} 个图层</small></div>
                <div className="atelier-native-layers">{rankedParts.map(([id, label]) => <div className="atelier-native-part-row" key={id}>
                    <Checkbox aria-label={`批量选择${label}`} checked={parts.includes(id)} disabled={operation.busy}
                        onChange={(event) => setParts((previous) => event.target.checked ? [...previous, id] : previous.filter((value) => value !== id))} />
                    <button type="button" disabled={operation.busy} aria-pressed={selected === id} onClick={() => {
                        setSelected(id);
                        if (layers.some((layer) => layer.id === id)) setView("part");
                    }}>
                        {label}{layers.some((layer) => layer.id === id) ? <small>已提取</small> : null}
                    </button>
                </div>)}</div>
            </section>
            <section className="atelier-native-panel atelier-character-settings" aria-label="部件提取设置">
                <h2>提取设置</h2>
                <strong>{labels[selected]}</strong>
                <FileButton label="导入部件蒙版" accept="image/*" disabled={!source || operation.busy} onFile={applyMask} />
                <small>使用同尺寸蒙版可直接保留原图像素。选择图像模型可补绘遮挡区域。</small>
                <Select aria-label="图像模型" value={selectedModel?.id} placeholder="选择支持参考图的模型" disabled={operation.busy}
                    options={models.map((item) => ({ value: item.id, label: item.label }))} onChange={setModel} />
                <Select aria-label="生成底色" value={backdrop} onChange={setBackdrop} disabled={operation.busy}
                    options={[{ value: "green", label: "绿底自动抠图" }, { value: "magenta", label: "洋红底自动抠图" }, { value: "alpha", label: "读取模型输出透明度" }]} />
                <Input.TextArea aria-label="提取要求" placeholder="补充部件范围或遮挡关系" value={detail}
                    onChange={(event) => setDetail(event.target.value)} disabled={operation.busy} />
                <Button type="primary" disabled={!source || !selectedModel || !missing.length || operation.busy}
                    onClick={() => generate(missing)}>提取所选部件</Button>
                <Button disabled={!source || !selectedModel || operation.busy} onClick={() => generate([selected])}>
                    {selectedLayer ? "重新提取此部件" : "提取此部件"}
                </Button>
                {operation.busy && <Button onClick={stop}>取消</Button>}
                {selectedLayer && <>
                    <div><Tag>{selectedLayer.source === "mask" ? "原图蒙版" : "模型补绘"}</Tag><small>{selectedLayer.width} × {selectedLayer.height}</small></div>
                    <div className="atelier-native-fields">
                        <Button disabled={operation.busy} onClick={() => movePart(selected, 1)}>上移</Button>
                        <Button disabled={operation.busy} onClick={() => movePart(selected, -1)}>下移</Button>
                        <Checkbox checked={selectedLayer.visible} disabled={operation.busy}
                            onChange={(event) => {
                                setLayers((previous) => previous.map((item) => item.id === selected ? { ...item, visible: event.target.checked } : item));
                                setPreview(undefined);
                            }}>在合成中显示</Checkbox>
                        <Button disabled={operation.busy} onClick={() => selectedLayer.image && void operation.run("正在保存 PNG…", async (signal) => {
                            await exportGameToolFile({ name: `${selectedLayer.name}.png`, blob: selectedLayer.image! }, { signal });
                        })}>下载 PNG</Button>
                    </div>
                </>}
            </section>
        </div>
        {operation.error && <p className="tools-error" role="alert">{operation.error}</p>}
        {operation.message && <p role="status">{operation.message}</p>}
    </div>;
}
