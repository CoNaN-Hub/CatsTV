import { PRODUCT_NAME } from "@/lib/product-brand";
import { Button, Checkbox, Input, Segmented, Select, Tag } from "antd";
import { FileUp } from "lucide-react";
import { useEffect, useState, type CSSProperties } from "react";
import { exportGameToolFile } from "./game-tool-delivery";
import { FileButton, useBlobPreview, useLayeredToolOperation } from "./layered-tool-common";
import { canvasPng, createRasterCanvas, inspectUiPsd, type UiLayer, type UiPsdProject } from "./psd-project";
import { buildUnityPackage, exportUnityPackage, type UnityLayerOverride } from "./psd-unity";

const kindLabels = { group: "组", image: "切图", text: "文字" };

function displayLayers(project: UiPsdProject, artboardId: string) {
    const included = new Set<string>();
    const depth = new Map<string, number>();
    return project.layers.flatMap((layer) => {
        if (artboardId && layer.id !== artboardId && !included.has(layer.parentId ?? "")) return [];
        included.add(layer.id);
        const level = depth.has(layer.parentId ?? "") ? depth.get(layer.parentId!)! + 1 : 0;
        depth.set(layer.id, level);
        return [{ layer, level }];
    });
}

async function cropPreview(preview: Blob, board: NonNullable<UiLayer["artboard"]>) {
    const bitmap = await createImageBitmap(preview);
    try {
        const { context, canvas } = createRasterCanvas(board.width, board.height);
        context.drawImage(bitmap, -board.x, -board.y);
        return canvasPng(canvas);
    } finally { bitmap.close(); }
}

export function PsdUnityTool({ initialProject }: { initialProject?: UiPsdProject }) {
    const [project, setProject] = useState<UiPsdProject | undefined>(initialProject);
    const [artboardId, setArtboardId] = useState("");
    const [selected, setSelected] = useState(() => initialProject?.layers.find(({ image }) => image)?.id ?? "");
    const [mode, setMode] = useState<"design" | "sprite">("design");
    const [inspector, setInspector] = useState<"layer" | "export">("layer");
    const [boardPreview, setBoardPreview] = useState<Blob>();
    const [overrides, setOverrides] = useState<Record<string, UnityLayerOverride>>({});
    const operation = useLayeredToolOperation();
    const layer = project?.layers.find((item) => item.id === selected);
    const boards = project?.layers.filter((item) => item.artboard) ?? [];
    const board = boards.find((item) => item.id === artboardId)?.artboard;
    const layerName = layer && (overrides[layer.id]?.name ?? layer.name);
    const stageWidth = board?.width ?? project?.width ?? 1;
    const stageHeight = board?.height ?? project?.height ?? 1;
    const visibleLayers = project ? displayLayers(project, artboardId) : [];
    const preview = useBlobPreview(mode === "sprite" ? layer?.image : board ? boardPreview : project?.preview);
    const aspect = mode === "sprite" && layer?.height ? layer.width / layer.height : stageWidth / stageHeight;

    useEffect(() => {
        setBoardPreview(undefined);
        if (!board || !project?.preview) return;
        let active = true;
        void cropPreview(project.preview, board).then((blob) => { if (active) setBoardPreview(blob); },
            () => { if (active) setBoardPreview(project.preview); });
        return () => { active = false; };
    }, [board, project]);

    function accept(file: File) {
        void operation.run("正在检查 PSD 图层与画板…", async (signal) => {
            if (!/\.(psd|psb)$/iu.test(file.name)) throw new Error("请选择 PSD 或 PSB 文件。");
            const next = await inspectUiPsd(file, signal);
            if (!next.layers.some((item) => item.image)) throw new Error("文件没有可单独导出的图层像素。");
            signal.throwIfAborted();
            setProject(next);
            setSelected(next.layers.find((item) => item.image)!.id);
            setArtboardId("");
            setMode("design");
            setInspector("layer");
            setOverrides({});
            return `已读取 ${next.layers.length} 个图层和图层组。`;
        });
    }

    function chooseBoard(next: string) {
        setArtboardId(next);
        if (project) {
            const layers = displayLayers(project, next);
            setSelected(layers.find(({ layer: item }) => item.image)?.layer.id ?? layers[0]?.layer.id ?? "");
        }
    }

    const changeOverride = (change: UnityLayerOverride) => {
        if (!layer) return;
        setOverrides((previous) => ({ ...previous, [layer.id]: { ...previous[layer.id], ...change } }));
    };

    const pickFile = <FileButton primary={!project} label={project ? "打开其他 PSD" : "选择 PSD 文件"} accept=".psd,.psb"
        disabled={operation.busy} onFile={accept} />;
    const exportPackage = <Button type="primary" disabled={!project || operation.busy} onClick={() =>
        project && void operation.run("正在生成 Unity 资源包…", async (signal) =>
            await exportUnityPackage(project, overrides, artboardId, signal) === "saved" ? "Unity 资源包已导出。" : "")}>
        导出 Unity 资源包
    </Button>;
    const selectLayer = (id: string) => { setSelected(id); setInspector("layer"); };

    return <div className="atelier-native-workbench atelier-unity">
        {!project ? <section className="atelier-native-drop" onDragOver={(event) => event.preventDefault()} onDrop={(event) => {
            event.preventDefault();
            const file = event.dataTransfer.files[0];
            if (file) accept(file);
        }}>
            <FileUp aria-hidden="true" size={30} />
            <h2>拖入 PSD 文件预览切图与组件</h2>
            {pickFile}
        </section> : <>
            <header className="atelier-native-toolbar atelier-unity-toolbar">
                {pickFile}
                <strong>{project.name}</strong>
                {boards.length ? <Select aria-label="导出画板" value={artboardId} disabled={operation.busy} onChange={chooseBoard}
                    options={[{ value: "", label: "全部画板" }, ...boards.map((item) => ({ value: item.id, label: item.name }))]} /> : null}
                <span className="atelier-native-spacer" />
                {exportPackage}
            </header>
            <div className="atelier-unity-editor">
                <section aria-label="PSD 图层" className="atelier-native-panel atelier-unity-tree">
                    <h2>图层结构 <small>{visibleLayers.length}</small></h2>
                    <div className="atelier-native-layers">{visibleLayers.map(({ layer: item, level }) =>
                        <button type="button" key={item.id} aria-pressed={item.id === selected} onClick={() => selectLayer(item.id)}
                            style={{ "--layer-depth": Math.min(level, 7) } as CSSProperties}>
                            <span>{overrides[item.id]?.name ?? item.name}</span><small>{item.artboard ? "画板" : kindLabels[item.kind]}</small>
                        </button>)}</div>
                </section>
                <section aria-label="PSD 预览" className="atelier-native-panel atelier-unity-stage">
                    <div className="atelier-native-toolbar">
                        <Segmented aria-label="预览模式" value={mode} onChange={setMode} options={[
                            { value: "design", label: "设计稿" }, { value: "sprite", label: "单层切图" },
                        ]} />
                        <span className="atelier-native-spacer" />
                        <small>{stageWidth} × {stageHeight}</small>
                    </div>
                    <div className="atelier-unity-viewport">
                        {preview ? <div className="atelier-unity-image" style={{ "--stage-aspect": aspect } as CSSProperties}>
                            <img src={preview} alt={mode === "design" ? "PSD 设计稿" : "所选图层切图"} />
                            {mode === "design" && layer && !layer.artboard && layer.width > 0 && layer.height > 0 &&
                                <div aria-hidden="true" className="atelier-unity-selection" style={{
                                    left: `${100 * (layer.x - (board?.x ?? 0)) / stageWidth}%`,
                                    top: `${100 * (layer.y - (board?.y ?? 0)) / stageHeight}%`,
                                    width: `${100 * layer.width / stageWidth}%`,
                                    height: `${100 * layer.height / stageHeight}%`,
                                }} />}
                        </div> : <p>{mode === "sprite" ? "当前图层没有独立的切图。" : "正在准备设计预览。"}</p>}
                    </div>
                </section>
                <section aria-label="导出设置" className="atelier-native-panel atelier-unity-inspector">
                    <Segmented aria-label="检查面板" value={inspector} onChange={setInspector} options={[
                        { value: "layer", label: "图层检查" }, { value: "export", label: "导出设置" },
                    ]} />
                    {inspector === "layer" && layer ? <>
                        <label>Unity 对象名称<Input value={layerName} disabled={operation.busy}
                            onChange={(event) => changeOverride({ name: event.target.value })} /></label>
                        <Checkbox checked={overrides[layer.id]?.included !== false} disabled={operation.busy}
                            onChange={(event) => changeOverride({ included: event.target.checked })}>包含此图层</Checkbox>
                        <small>位置 ({layer.x}, {layer.y}) · {layer.width} × {layer.height}</small>
                        {!layer.visible && <Tag>PSD 中已隐藏</Tag>}
                        {layer.effects.length ? <div>{layer.effects.map((effect) => <Tag key={effect}>{effect}</Tag>)}</div> : null}
                    </> : <>
                        <h2>Unity 导入</h2>
                        <p>在 Unity 项目的 Assets 下解压资源包，选择 manifest.json 后运行 Tools → {PRODUCT_NAME} → Import PSD UI Manifest。</p>
                        <Button disabled={operation.busy} onClick={() => void operation.run("正在生成清单…", async (signal) => {
                            const { manifest } = buildUnityPackage(project, overrides, artboardId);
                            await exportGameToolFile({ name: `${project.name}.manifest.json`,
                                blob: new Blob([JSON.stringify(manifest, null, 2)], { type: "application/json" }) }, { signal });
                        })}>单独导出清单</Button>
                    </>}
                </section>
            </div>
        </>}
        {operation.error && <p className="tools-error" role="alert">{operation.error}</p>}
        {operation.message && <p role="status">{operation.message}</p>}
    </div>;
}
