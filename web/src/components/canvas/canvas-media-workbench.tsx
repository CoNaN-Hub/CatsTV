import type { ReferenceEditModel } from "@/services/tool-generation/reference-draft";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { App } from "antd";
import { Box, ChevronRight, Crop, Expand, Layers, LoaderCircle, Plus, RectangleHorizontal, RotateCw, Spotlight, Trash2, Waves } from "lucide-react";
import { CachedResourceImage } from "@/components/cached-resource-image";
import { activeImageHistoryIndex, resolveCanvasNodeImageHistory } from "@/lib/canvas/canvas-image-history";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { useCanvasNodeActions } from "./canvas-node-action-context";
import { SmartImageEditor } from "./smart-image-editor";
import { resizeRequest, type ImageTool, type LocalResize } from "@/lib/canvas/image-edit";
import type { RunImageEdit } from "@/services/canvas-image-edit";
import { MediaEditorShell, MediaFrame, MediaInspector, type MediaView } from "./media-editor-shell";
import { VideoWorkbench } from "./media-video-workbench";
import { AnglePanel, LightPanel, EnhancePanel, type ExtendOptions } from "./media-generation-panels";
import type { CanvasImageAngleParams } from "./canvas-node-angle-dialog";
import type { CanvasImageLightingOptions } from "@/lib/canvas/canvas-lighting";
import type { CanvasUpscaleSettings } from "@/lib/canvas/canvas-upscale";
import { ImageAdjustments } from "./canvas-image-adjustments";
import { SequenceThumb } from "./nodes/sequence-assets";

type Action = (node: CanvasNodeData) => void;
export type WorkbenchProps = {
    node: CanvasNodeData;
    inputs: CanvasNodeData[];
    runEdit?: RunImageEdit;
    save?: (node: CanvasNodeData, url: string, name: string, sources?: string[]) => Promise<void>;
    removeHistory?: (id: string, item: string) => void;
    enhance: (node: CanvasNodeData, settings: CanvasUpscaleSettings) => void;
    lighting: (node: CanvasNodeData, options: CanvasImageLightingOptions, prompt: string, model?: ReferenceEditModel) => void;
    angle: (node: CanvasNodeData, params: CanvasImageAngleParams, model?: ReferenceEditModel) => void;
    extend?: (node: CanvasNodeData, options: ExtendOptions) => void;
    audio: Action;
    download: Action;
    edit: Action;
    close: () => void;
};

export function CanvasMediaWorkbench(props: WorkbenchProps) {
    return props.node.type === CanvasNodeType.Video ? <VideoWorkbench {...props} /> : <ImageWorkbench {...props} />;
}

type Adjustment = "裁剪" | "旋转" | "调整" | "添加图层";
function ImageWorkbench({ node, inputs, save, runEdit, enhance, lighting, angle, download, edit, close, removeHistory }: WorkbenchProps) {
    const { modal, message } = App.useApp();
    const actions = useCanvasNodeActions();
    const history = resolveCanvasNodeImageHistory(node);
    const index = Math.max(0, activeImageHistoryIndex(node, history));
    const [smart, show] = useState<ImageTool>();
    const [operation, set] = useState<Adjustment>();
    const [tool, open] = useState<"打光" | "多角度" | "高清放大">();
    const [busy, progress] = useState("");
    const rail = useRef<HTMLDivElement>(null);
    const [measured, measure] = useState<{ key?: string; w: number; h: number; src: string }>();
    const key = node.metadata?.storageKey || node.metadata?.content;
    const w = (measured && measured.key === key ? measured.w : node.metadata?.naturalWidth) || node.width;
    const h = (measured && measured.key === key ? measured.h : node.metadata?.naturalHeight) || node.height;
    const dimensions = w + " × " + h;
    const writable = !!save && !node.metadata?.locked;
    const editable = writable && !!runEdit;
    const canSwitch = !!actions.stepImageHistory && !busy && !node.metadata?.locked && !smart && !operation && !tool;

    const changed = useRef(false);
    useEffect(() => {
        rail.current?.querySelector("[aria-pressed=true]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }, [index]);
    async function step(i: number) {
        if (i === index || !canSwitch || changed.current) return;
        changed.current = true;
        try {
            await actions.stepImageHistory?.(node.id, i - index);
        } finally {
            changed.current = false;
        }
    }
    const commit = (fn: Action) => {
        close();
        fn(node);
    };
    const resize = async (engine: LocalResize) => {
        if (!runEdit || busy || changed.current) return;
        changed.current = true;
        progress("正在放大…");
        try {
            const result = await runEdit(node, resizeRequest(engine, w, h), progress);
            if (result.length) close();
        } catch (err) {
            message.error(err instanceof Error ? err.message : "放大失败");
        } finally {
            progress("");
            changed.current = false;
        }
    };
    const thumbnails =
        history.length > 1 ? (
            <div className="mw-rail" aria-label="生成历史" ref={rail}>
                {history.map((item, i) => (
                    <button key={item.id} disabled={!canSwitch} aria-pressed={index === i} aria-label={"预览变体 " + (i + 1)} onClick={() => void step(i)}>
                        <CachedResourceImage storageKey={item.storageKey} src={item.content} alt="" previewSize={256} />
                    </button>
                ))}
            </div>
        ) : null;
    const remove = () => modal.confirm({ title: "从生成历史中移除当前图片？", content: "其余版本和素材库中的原件会保留。", okText: "移除", cancelText: "取消", onOk: () => removeHistory?.(node.id, history[index].id) });
    const back = () => {
        if (smart === "自动分层" || operation === "添加图层") initial("layers");
        else initial("tools");
        show(undefined);
        set(undefined);
        open(undefined);
    };
    const [section, initial] = useState<"tools" | "layers">("tools");
    function layout(preview: ReactNode, sidebar: ReactNode, ratio: number, waiting = false, undo?: () => void, redo?: () => void, saveFile?: () => void) {
        return (
            <MediaEditorShell
                node={node}
                title="图片生成"
                close={close}
                index={index}
                count={Math.max(1, history.length)}
                previous={canSwitch && index > 0 ? () => void step(index - 1) : undefined}
                next={canSwitch && index < history.length - 1 ? () => void step(index + 1) : undefined}
                undo={undo}
                redo={redo}
                download={saveFile || (() => download(node))}
                rail={thumbnails}
                bottomAction={
                    history.length > 1 && canSwitch && removeHistory ? (
                        <button className="mw-trash" aria-label="移除当前版本" onClick={remove}>
                            <Trash2 />
                        </button>
                    ) : null
                }
                escape={
                    smart || operation || tool
                        ? () => {
                              if (!waiting) back();
                          }
                        : undefined
                }
                sidebar={smart || operation ? <MediaInspector node={node} inputs={inputs} dimensions={dimensions} detail={sidebar} /> : sidebar}
            >
                {(view: MediaView) => (
                    <MediaFrame view={view} ratio={ratio} node={node} interactive={!!smart || !!operation}>
                        {preview}
                    </MediaFrame>
                )}
            </MediaEditorShell>
        );
    }
    if (smart && runEdit) return <SmartImageEditor tool={smart} node={node} run={runEdit} back={back} close={close} render={layout} />;
    if (operation && save)
        return (
            <ImageAdjustments
                node={node}
                mode={operation}
                back={back}
                render={layout}
                save={async (url, sources) => {
                    await save(node, url, operation, sources);
                    close();
                }}
            />
        );
    const detail =
        tool === "打光" ? (
            <LightPanel
                node={node}
                back={back}
                lighting={(...args) => {
                    close();
                    lighting(...args);
                }}
            />
        ) : tool === "多角度" ? (
            <AnglePanel
                node={node}
                preview={measured && measured.key === key ? measured.src : undefined}
                back={back}
                angle={(...args) => {
                    close();
                    angle(...args);
                }}
            />
        ) : tool === "高清放大" ? (
            <EnhancePanel
                node={node}
                width={w}
                height={h}
                back={back}
                localResize={editable ? resize : undefined}
                resizing={!!busy}
                enhance={(...args) => {
                    close();
                    enhance(...args);
                }}
            />
        ) : undefined;
    const panel = (
        <MediaInspector
            detail={detail}
            node={node}
            initial={section}
            inputs={inputs}
            dimensions={dimensions}
            edit={() => commit(edit)}
            layers={
                <div className="mw-card mw-layers">
                    <div>
                        <SequenceThumb source={node} />
                        基础图层
                    </div>
                    <div className="mw-ratios">
                        <button disabled={!editable || !!busy} onClick={() => show("智能抠图")}>
                            <span className="mw-cutout" />
                            抠图
                        </button>
                        <button title="自动分层" disabled={!editable || !!busy} onClick={() => show("自动分层")}>
                            <Layers />
                            分解
                        </button>
                        <button aria-label="添加图层" title="添加图层" disabled={!writable || !!busy} onClick={() => set("添加图层")}>
                            <Plus />
                        </button>
                    </div>
                </div>
            }
        >
            <div className="mw-card mw-tools">
                <h3>快捷操作</h3>
                <div className="mw-quick">
                    <button aria-label="抠图" title="智能抠图" disabled={!editable || !!busy} onClick={() => show("智能抠图")}>
                        <span className="mw-cutout" />
                        抠图
                    </button>
                    <button disabled={!writable || !!busy} onClick={() => set("裁剪")}>
                        <Crop />
                        裁剪
                    </button>
                    <button disabled={!writable || !!busy} onClick={() => set("旋转")}>
                        <RotateCw />
                        旋转
                    </button>
                    <button disabled={!editable || !!busy} onClick={() => show("动点做图")}>
                        <Waves />
                        动点做图
                    </button>
                </div>
                <h3>调整</h3>
                <button disabled={!writable || !!busy} onClick={() => open("打光")}>
                    <Spotlight />
                    打光
                    <ChevronRight />
                </button>
                <button disabled={!writable || !!busy} onClick={() => open("多角度")}>
                    <Box />
                    多角度
                    <ChevronRight />
                </button>
                <button aria-label="高清放大" disabled={!writable || !!busy} onClick={() => open("高清放大")}>
                    <span className="mw-hd">HD</span>高清放大
                    <ChevronRight />
                </button>
                <button disabled={!editable || !!busy} onClick={() => show("AI 扩图")}>
                    <RectangleHorizontal />
                    扩图
                    <ChevronRight />
                </button>
                <button aria-label="调整" disabled={!writable || !!busy} onClick={() => set("调整")}>
                    <Expand />
                    调整<small>{dimensions}</small>
                    <ChevronRight />
                </button>
            </div>
        </MediaInspector>
    );
    return layout(
        <>
            <CachedResourceImage
                key={key}
                eager
                storageKey={node.metadata?.storageKey}
                src={node.metadata?.content}
                draggable={false}
                alt={node.title}
                fallback={<span role="alert">无法读取图片</span>}
                loadingFallback={<LoaderCircle className="animate-spin" />}
                onLoad={(e) => measure({ key, w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight, src: e.currentTarget.currentSrc || e.currentTarget.src })}
            />
            {busy && (
                <span className="mw-status" role="status">
                    <LoaderCircle className="animate-spin" />
                    {busy}
                </span>
            )}
        </>,
        panel,
        w / h,
    );
}
