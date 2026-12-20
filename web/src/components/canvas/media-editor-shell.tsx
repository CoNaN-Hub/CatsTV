import { isDesktopShellRuntime } from "@/lib/desktop-shell";
import {resultSettings} from "@/lib/canvas/canvas-result-settings";
import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { AppModal } from "@/components/ui/product/app-modal";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Download, Info, Layers, Maximize2, Minimize2, Move, Redo2, Terminal, Undo2, WandSparkles } from "lucide-react";
import { useCopyText } from "@/hooks/use-copy-text";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { SequenceThumb } from "./nodes/sequence-assets";

import "./canvas-media-workbench.css";

export const MediaComposerContext = createContext<((node: CanvasNodeData, root: RefObject<HTMLElement | null>, close: () => void) => ReactNode) | undefined>(undefined);

export function useEditSteps<T>(initial: T, key = "default") {
    type Stack = { items: T[]; at: number };
    const [history, set] = useState<Record<string, Stack>>({});
    const stack = history[key] ?? { items: [initial], at: 0 };
    const update = (edit: (s: Stack) => Stack) => set((states) => ({ ...states, [key]: edit(states[key] ?? stack) }));
    const { items, at } = stack;
    return {
        value: items[at],
        change: (next: T) => update((s) => ({ items: [...s.items.slice(Math.max(0, s.at - 48), s.at + 1), next], at: Math.min(s.at + 1, 49) })),
        undo: at > 0 ? () => update((s) => ({ ...s, at: Math.max(s.at - 1, 0) })) : undefined,
        redo: at < items.length - 1 ? () => update((s) => ({ ...s, at: Math.min(s.at + 1, s.items.length - 1) })) : undefined,
    };
}

export function MediaNumber({ value, min, max, onChange, label }: { value: number; min: number; max: number; onChange: (n: number) => void; label: string }) {
    const [draft, write] = useState<string>();
    return (
        <input
            type="number"
            aria-label={label}
            value={draft ?? value}
            min={min}
            max={max}
            onChange={(e) => {
                const next = e.target.valueAsNumber;
                write(e.target.value);
                if (Number.isFinite(next) && next >= min && next <= max && Math.round(next) !== value) onChange(Math.round(next));
            }}
            onBlur={() => write(undefined)}
            onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
            }}
        />
    );
}

type View = { zoom: number; pan: boolean; full: boolean; fullscreen: () => void };
type ShellProps = {
    node: CanvasNodeData;
    title: string;
    close: () => void;
    children: (view: View) => ReactNode;
    sidebar: ReactNode;
    previous?: () => void;
    next?: () => void;
    index: number;
    count: number;
    undo?: () => void;
    redo?: () => void;
    download?: () => void;
    exports?: ReactNode;
    escape?: () => void;
    rail?: ReactNode;
    bottomAction?: ReactNode;
};
export function MediaEditorShell({ node, title, children, sidebar, close, previous, next, index, count, undo, redo, download, exports, escape, rail, bottomAction }: ShellProps) {
    const video = node.type === CanvasNodeType.Video;
    const audio = node.type === CanvasNodeType.Audio;
    const [zoom, setZoom] = useState(100);
    const [panel, setPanel] = useState(280);
    const [menu, setMenu] = useState("");
    const [full, setFull] = useState(false);
    const [pan, setPan] = useState(false);
    const root = useRef<HTMLElement>(null);

    const composer = useContext(MediaComposerContext);
    const resize = (width: number) => setPanel(Math.min(500, Math.max(252, Math.round(width))));
    const select = (size: number) => {
        setZoom(Math.max(25, Math.min(400, size)));
        setMenu("");
    };
    const fullscreen = () => setFull((v) => !v);
    const exit = () => {
        if (menu) setMenu("");
        else if (full) setFull(false);
        else (escape || close)();
    };
    return (
        <AppModal
            flush
            open
            afterOpenChange={(open) => {
                if (!open || !root.current) return;
                const active = document.activeElement;
                if (!root.current.contains(active) || active === root.current.querySelector(".mw-name button")) root.current.focus({ preventScroll: true });
            }}
            width="100vw"
            footer={null}
            closable={false}
            centered
            rootClassName="media-workbench"
            transitionName=""
            onCancel={exit}
            keyboard={false}
        >
            <section
                ref={root}
                tabIndex={-1}
                className="mw"
                data-mac-window={isDesktopShellRuntime() && /Mac/.test(navigator.platform)}
                aria-label={audio ? "音频编辑器" : video ? "视频编辑器" : "图片编辑器"}
                data-media-editor
                data-canvas-no-drag
                onMouseDown={e=>e.stopPropagation()}
                onClick={e=>e.stopPropagation()}
                onDoubleClick={e=>e.stopPropagation()}
                onContextMenu={e=>e.stopPropagation()}
                data-video={video}
                data-full={full}
                data-canvas-keyboard-scope
                data-canvas-no-zoom
                style={{ "--mw-width": panel + "px" } as CSSProperties}
                onPointerDown={(e) => {
                    e.stopPropagation();
                    if (!(e.target as Element).closest(".mw-popover")) setMenu("");
                }}
                onWheel={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.defaultPrevented || e.nativeEvent.isComposing) return;
                    if (e.key === "Escape") {
                        if (!root.current?.querySelector(".canvas-assistant-mark-layer")) exit();
                        return;
                    }
                    if ((e.target as Element).closest("textarea, input, select, [contenteditable], [role=separator], .canvas-assistant-launcher")) return;
                    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
                        e.preventDefault();
                        (e.shiftKey ? redo : undo)?.();
                    }
                    if (e.key === "ArrowLeft") previous?.();
                    if (e.key === "ArrowRight") next?.();
                }}
            >
                <header className="mw-top">
                    <div className="mw-name">
                        <button aria-label="关闭更多编辑" title="返回画布" onClick={close}>
                            <ChevronLeft />
                        </button>
                        <strong title={node.title}>{title}</strong>
                        <div className="mw-counter">
                            <button aria-label="上一个" disabled={!previous} onClick={previous}>
                                <ChevronLeft />
                            </button>
                            <span>
                                {index + 1}/{count}
                            </span>
                            <button aria-label="下一个" disabled={!next} onClick={next}>
                                <ChevronRight />
                            </button>
                        </div>
                    </div>
                    <div className="mw-pill mw-zoom mw-popover">
                        <button aria-label="将预览缩放重置为 100%" title="重置缩放" onClick={() => select(100)}>
                            {zoom}%
                        </button>
                        <button aria-label="选择预览缩放比例" aria-expanded={menu === "zoom"} onClick={() => setMenu(menu === "zoom" ? "" : "zoom")}>
                            <ChevronDown />
                        </button>
                        {menu === "zoom" && (
                            <div role="menu" className="mw-menu">
                                {[50, 75, 100, 125, 150, 200].map((n) => (
                                    <button role="menuitem" key={n} onClick={() => select(n)}>
                                        {n}%{n === zoom && <Check />}
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                    <div className="mw-buttons">
                        <div className="mw-pill">
                            {!video && !audio && (
                                <button aria-label="移动画面" title="移动画面" aria-pressed={pan} onClick={() => setPan(!pan)}>
                                    <Move />
                                </button>
                            )}
                            {!audio && <><button aria-label="撤销" title="撤销" onClick={undo} disabled={!undo}>
                                <Undo2 />
                            </button>
                            <button aria-label="重做" title="重做" onClick={redo} disabled={!redo}>
                                <Redo2 />
                            </button></>}
                            {!video && (
                                <button aria-label="下载当前素材" title="下载" disabled={!download} onClick={download}>
                                    <Download />
                                </button>
                            )}
                        </div>
                        {video && (
                            <div className="mw-pill mw-popover">
                                <button className="mw-export" aria-expanded={menu === "export"} onClick={() => setMenu(menu === "export" ? "" : "export")}>
                                    导出 <ChevronDown />
                                </button>
                                {menu === "export" && (
                                    <div className="mw-menu mw-export-menu" role="menu" onClick={() => setMenu("")}>
                                        {exports}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                </header>
                <div className="mw-body">
                    {rail}
                    <main
                        className="mw-main"
                        data-canvas-viewport=""
                        onWheel={(e) => {
                            if (e.ctrlKey || e.metaKey) {
                                e.preventDefault();
                                select(zoom + (e.deltaY > 0 ? -5 : 5));
                            }
                        }}
                    >
                        {children({ zoom, pan, full, fullscreen })}
                    </main>
                    <div
                        className="mw-grip"
                        role="separator"
                        tabIndex={0}
                        aria-label="调整编辑面板宽度"
                        aria-orientation="vertical"
                        aria-valuemin={252}
                        aria-valuemax={500}
                        aria-valuenow={panel}
                        onDoubleClick={() => resize(280)}
                        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
                        onPointerMove={(e) => {
                            if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(e.currentTarget.parentElement!.getBoundingClientRect().right - e.clientX - 12);
                        }}
                        onKeyDown={(e) => {
                            if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
                                e.preventDefault();
                                resize(panel + (e.key === "ArrowLeft" ? 12 : -12));
                            }
                        }}
                    />
                    <aside className="mw-side" aria-label="工具" data-canvas-wheel-scroll>
                        {sidebar}
                    </aside>
                </div>
                <footer className="mw-footer">
                    {composer?.(node, root, close)}
                    {bottomAction}
                </footer>
            </section>
        </AppModal>
    );
}

export function MediaFrame({ node, view, ratio, children, interactive = false }: { node: CanvasNodeData; view: View; ratio: number; children: ReactNode; interactive?: boolean }) {
    const area = useRef<HTMLDivElement>(null);
    const [size, setSize] = useState({ width: 0, height: 0 });
    const [offset, move] = useState({ x: 0, y: 0 });
    const drag = useRef<{ x: number; y: number } | null>(null);
    useEffect(() => {
        const observer = new ResizeObserver(([entry]) => setSize(entry.contentRect));
        observer.observe(area.current!);
        return () => observer.disconnect();
    }, []);
    useEffect(() => {
        move({ x: 0, y: 0 });
    }, [view.zoom, view.full, node.id]);
    const width = (Math.min(size.width, size.height * ratio) * view.zoom) / 100;
    const canPan = view.pan || (!interactive && view.zoom > 100);
    return (
        <div className="mw-area" ref={area}>
            <div
                className="mw-frame"
                data-node-id={node.id}
                data-panning={canPan}
                style={{ width, height: width / ratio, transform: "translate(" + offset.x + "px," + offset.y + "px)" }}
                onPointerDownCapture={(e) => {
                    if (!canPan || (e.target as Element).closest("button")) return;
                    e.stopPropagation();
                    e.currentTarget.setPointerCapture(e.pointerId);
                    drag.current = { x: e.clientX - offset.x, y: e.clientY - offset.y };
                }}
                onPointerMove={(e) => {
                    if (drag.current) {
                        const clamp = (p: number, d: number) => Math.max(-d, Math.min(d, p));
                        move({ x: clamp(e.clientX - drag.current.x, width * 0.48), y: clamp(e.clientY - drag.current.y, (width / ratio) * 0.48) });
                    }
                }}
                onLostPointerCapture={() => {
                    drag.current = null;
                }}
            >
                {children}
            </div>
            <button
                className="mw-full"
                aria-label={view.full ? "退出全屏" : "全屏查看"}
                title={view.full ? "退出全屏" : "全屏查看"}
                onClick={view.fullscreen}
                style={{ right: Math.max(8, (size.width - width) / 2 - offset.x + 8), top: Math.max(8, (size.height - width / ratio) / 2 + offset.y + 8) }}
            >
                {view.full ? <Minimize2 /> : <Maximize2 />}
            </button>
        </div>
    );
}

export type MediaView = View;
type Disclosure = "prompt" | "tools" | "info" | "layers" | "";
export function MediaInspector({
    node,
    inputs,
    dimensions,
    duration,
    children,
    layers,
    clip,
    edit,
    detail,
    initial = "tools",
}: {
    node: CanvasNodeData;
    inputs: CanvasNodeData[];
    dimensions: string;
    duration?: number;
    children?: ReactNode;
    detail?: ReactNode;
    layers?: ReactNode;
    clip?: string;
    edit?: () => void;
    initial?: Disclosure;
}) {
    const [open, set] = useState<Disclosure>(initial);
    const meta = node.metadata;
    const {prompt,details:sourceSettings}=resultSettings(node);
    const copy = useCopyText();
    const details = [
        ["尺寸", dimensions],
        ["时长", duration ? Number((duration / 1000).toFixed(2)) + "s" : ""],
        ...sourceSettings.filter(([key])=>!["尺寸","实际时长","格式"].includes(key)),
        ["类型", meta?.mimeType],
        ["名称", node.title],
    ].filter(([, v]) => v);
    function row(id: Disclosure, icon: ReactNode, text: string, extra?: string) {
        return (
            <button className="mw-row" aria-expanded={open === id} onClick={() => set(open === id ? "" : id)}>
                {icon}
                {text}
                {extra && <small title={extra}>{extra}</small>}
            </button>
        );
    }
    return (
        <>
            <div className="mw-group">
                {row("prompt", <Terminal />, "生成提示词", open !== "prompt" ? prompt : undefined)}
                {open === "prompt" && (
                    <div className="mw-card mw-copy">
                        <button aria-label="复制提示词" disabled={!prompt} onClick={() => copy(prompt, "提示词已复制")}>
                            <Copy />
                        </button>
                        <p>{prompt || "暂无提示词"}</p>
                        {!!inputs.length && (
                            <div className="mw-thumbs">
                                {inputs.map((n) => (
                                    <span key={n.id} title={n.title}>
                                        {n.type === CanvasNodeType.Text ? n.metadata?.content : <SequenceThumb source={n} />}
                                    </span>
                                ))}
                            </div>
                        )}
                        {edit && !meta?.locked && (
                            <button onClick={edit}>
                                编辑生成提示词 <ChevronRight />
                            </button>
                        )}
                    </div>
                )}
            </div>
            {detail ? (
                <div className="mw-group mw-detail">{detail}</div>
            ) : (
                <div className="mw-group">
                    {row("tools", <WandSparkles />, "更多编辑", clip)}
                    {open === "tools" && children}
                </div>
            )}
            {!detail && layers && (
                <div className="mw-group">
                    {row("layers", <Layers />, "图层", "基础图层")}
                    {open === "layers" && layers}
                </div>
            )}
            <div className="mw-group">
                {row("info", <Info />, "更多信息")}
                {open === "info" && (
                    <div className="mw-card mw-info">
                        <button aria-label="一键复制" onClick={() => copy(details.map((k) => k.join("  ")).join("\n"), "参数已复制")}>
                            参数 <Copy />
                        </button>
                        {details.map(([k, v]) => (
                            <div key={k}>
                                {k}
                                <span>{v}</span>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </>
    );
}
