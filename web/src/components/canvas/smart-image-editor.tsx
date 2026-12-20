import { useEffect, useRef, useState, type PointerEvent } from "react";
import { ArrowLeft, ArrowUpRight, LoaderCircle, Lock, LockOpen, Trash2 } from "lucide-react";
import type { CanvasNodeData } from "@/types/canvas";
import { scopedLocalStorage } from "@/lib/user-scope";
import { availableEditEngines, defaultMark, engines, expansionFrame, type EditFrame, type EditPoint, type ImageEdit, type ImageTool, type MotionMark } from "@/lib/canvas/image-edit";
import { useLocalImageTools } from "@/hooks/use-local-image-tools";
import { BrowserBridgeHint } from "@/components/browser-bridge-hint";
import { LocalToolInstall } from "@/components/local-tool-install";
import { useVisualToolModels } from "@/services/tool-generation/visual-models";
import { routeFor } from "@/services/tool-generation/visual-routing";
import { suggestMotion, type RunImageEdit } from "@/services/canvas-image-edit";
import { MotionCost } from "./visual-edit-cost";
import { VisualEditSuggestion } from "./visual-edit-suggestion";
import { readLayer } from "./canvas-image-layers";
import type { ReactNode } from "react";
import "./smart-image-editor.css";

type Props = { initial?: ImageEdit; initialEngine?: string; node: CanvasNodeData; tool: ImageTool; run: RunImageEdit; back: () => void; close: () => void; render: (preview: ReactNode, panel: ReactNode, ratio: number, busy: boolean) => ReactNode };
const clamp = (value: number, max = 1) => Math.min(max, Math.max(0, value));

// A single configured API id can expose both image and video operations.
// Only the picker key is namespaced. The provider always receives its original id.
function choiceKey(id: string, motionKind?: "image" | "video") {
    return motionKind === "image" && !id.startsWith("tool-local:") ? "motion-image:" + id : id;
}

export function SmartImageEditor({ initial, initialEngine, node, tool, run, back, close, render }: Props) {
    const expand = tool === "AI 扩图";
    const moving = tool === "动点做图";
    const layers = tool === "自动分层";
    const [gif, setGif] = useState(initial?.action !== "edit");
    const action: ImageEdit["action"] = expand ? "expand" : layers ? "layers" : moving ? (gif ? "animate" : "edit") : "cutout";
    const channels = useVisualToolModels(action);
    const available = useLocalImageTools(!expand);
    const installed = available.data?.engines ?? [];
    const canSuggest = installed.includes("birefnet") || installed.includes("isnet");
    const local = availableEditEngines(tool, installed);
    const remote = channels.models.filter(model => !layers || !model.id.startsWith("tool-local:") || canSuggest);
    const choicesByKey = new Map(remote.map(model => [choiceKey(model.id, model.motionKind), model]));
    const models = [...choicesByKey.keys(), ...local];
    const preference = "visual-tool-" + action;
    const [choices, setChoices] = useState<Record<string,string>>({});
    const [motionSize, setMotionSize] = useState(initial?.action === "animate" ? initial.route?.resolution : undefined);
    const previous = initial && initial.action === action ? choiceKey(initial.engine, initial.route?.motionKind) : initialEngine;
    const chosen = choices[action] ?? (previous && !["mirror", "flux", "banana", "codex"].includes(previous) ? previous : scopedLocalStorage.getItem(preference));
    // For GIF and point editing the local model only suggests a subject.
    // Manual marks and a verified remote route must not wait for that probe.
    const detecting = channels.loading || (!moving && available.isLoading);
    // Discovery is asynchronous. Never silently submit the first channel to reply.
    // A manual or remembered choice can be used as soon as it is verified.
    const auto = detecting ? "" : models.find(key => key !== "edge" && !choicesByKey.get(key)?.previewOnly) ?? "";
    const selected = chosen ? models.includes(chosen) ? chosen : "" : auto;
    const model = choicesByKey.get(selected);
    const engine = model?.id ?? selected;
    const imageMotion = model?.motionKind === "image";
    const sizeLabel = imageMotion ? "关键帧分辨率" : "视频清晰度";
    const cloud = !!model;
    function chooseEngine(value: string) {
        setChoices(old => ({ ...old, [action]: value }));
        setMotionSize(undefined);
        if (!choicesByKey.get(value)?.previewOnly) scopedLocalStorage.setItem(preference, value);
        fail("");
    }
    const [image, setImage] = useState<HTMLImageElement>();
    const [frame, setFrame] = useState<EditFrame>({ width: 1, height: 1, left: 0, top: 0 });
    const [prompt, setPrompt] = useState(initial?.prompt ?? "");
    const [limit, setLimit] = useState(initial?.limit ?? 6);
    const [marks, setMarks] = useState<MotionMark[]>(initial?.marks ?? []);
    const [index, select] = useState(0);
    const [brush, setPaint] = useState<MotionMark["scope"]>("object");
    const paint = !canSuggest && brush === "object" ? "area" : brush;
    const [loading, setLoading] = useState("");
    const [error, fail] = useState("");
    const [tip, setTip] = useState("");
    const submitting = useRef(false);
    const canvas = useRef<HTMLCanvasElement>(null);
    const drag = useRef<{ point: EditPoint; frame: EditFrame; mark?: MotionMark; index: number } | undefined>(undefined);
    const current = marks[index];
    const w = image?.naturalWidth || 1,
        h = image?.naturalHeight || 1;
    const settings = (() => {
        if (!model) return {};
        try {
            const sized = action === "animate" && motionSize && model.resolutions.includes(motionSize) ? { ...model, resolutions:[motionSize] } : model;
            return { route: routeFor(sized, action, frame.width, frame.height) };
        } catch (e) {
            return { issue: (e as Error).message };
        }
    })();
    const route = settings.route;
    useEffect(() => {
        const controller = new AbortController();
        readLayer(node)
            .then((img) => {
                if (controller.signal.aborted) return;
                setFrame(expand && initial && initial.width >= img.naturalWidth && initial.height >= img.naturalHeight && initial.left + img.naturalWidth <= initial.width && initial.top + img.naturalHeight <= initial.height
                    ? { width: initial.width, height: initial.height, top: initial.top, left: initial.left }
                    : expansionFrame(img.naturalWidth, img.naturalHeight, undefined, expand ? 1.22 : 1));
                setImage(img);
            })
            .catch((e) => {
                if (!controller.signal.aborted) fail(e.message);
            });
        return () => controller.abort();
    }, [node.id, node.metadata?.storageKey, expand, initial]);

    useEffect(() => {
        const controller = new AbortController();
        if (moving && canSuggest && brush === "object" && !initial?.marks.length) {
            setTip("正在定位画面主体…");
            suggestMotion(node, controller.signal)
                .then((points) => {
                    if (controller.signal.aborted) return;
                    setMarks((old) => (old.length ? old : points.map((point) => defaultMark(point, "object"))));
                    setTip("识别到 " + points.length + " 个主体，点击编号可编辑。");
                })
                .catch((e) => {
                    if (!controller.signal.aborted) setTip(e.message + " 可手动圈选。");
                });
        }
        return () => controller.abort();
    }, [node.id, node.metadata?.storageKey, canSuggest, moving, brush, initial]);

    useEffect(() => {
        const target = canvas.current;
        if (!image || !target) return;
        const { width, height, left, top } = frame;
        const scale = Math.min(1, 1800 / Math.max(width, height));
        target.width = Math.round(width * scale);
        target.height = Math.round(height * scale);
        const ctx = target.getContext("2d")!;
        ctx.drawImage(image, left * scale, top * scale, w * scale, h * scale);
        if (!moving) return;
        const px = target.width,
            py = target.height;
        const size = Math.max(12, Math.round(Math.min(px, py) * 0.032));
        ctx.lineWidth = Math.max(2, size * 0.1);
        marks.forEach((mark, i) => {
            const x = mark.at[0] * px,
                y = mark.at[1] * py;
            const tx = mark.to[0] * px,
                ty = mark.to[1] * py;
            ctx.strokeStyle = i === index ? "#fdc947" : "#fafafa";
            ctx.fillStyle = "rgba(253,201,71,.20)";
            ctx.beginPath();
            if (mark.scope === "area") ctx.arc(x, y, Math.min(px, py) * mark.radius, 0, 2 * Math.PI);
            else mark.path?.forEach((p) => ctx.lineTo(p[0] * px, p[1] * py));
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
            if (action === "animate" && Math.hypot(tx - x, ty - y) > size) {
                const theta = Math.atan2(ty - y, tx - x);
                ctx.beginPath();
                ctx.moveTo(x, y);
                ctx.lineTo(tx, ty);
                for (const side of [-1, 1]) {
                    ctx.moveTo(tx, ty);
                    ctx.lineTo(tx - size * Math.cos(theta + side * 0.52), ty - size * Math.sin(theta + side * 0.52));
                }
                ctx.stroke();
            }
            ctx.beginPath();
            ctx.arc(x, y, size, 0, 2 * Math.PI);
            ctx.fillStyle = ctx.strokeStyle;
            ctx.fill();
            ctx.fillStyle = "#171717";
            ctx.font = "bold " + size * 1.2 + "px system-ui";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(String(i + 1), x, y);
        });
    }, [image, marks, index, frame, moving, action, w, h]);

    function position(e: PointerEvent<HTMLCanvasElement>): EditPoint {
        const r = e.currentTarget.getBoundingClientRect();
        return [clamp((e.clientX - r.left) / r.width), clamp((e.clientY - r.top) / r.height)];
    }
    function down(e: PointerEvent<HTMLCanvasElement>) {
        if (loading || (!moving && !expand) || !image || !e.isPrimary) return;
        const point = position(e);
        const hit = marks.findIndex((m) => Math.hypot((point[0] - m.at[0]) * w, (point[1] - m.at[1]) * h) < Math.min(w, h) * 0.044);
        if (moving && hit < 0 && marks.length >= 8) {
            fail("最多添加 8 个标记");
            return;
        }
        const i = hit >= 0 ? hit : marks.length;
        const mark = hit >= 0 ? marks[hit] : { ...defaultMark(point, paint), path: paint === "lasso" ? [point] : undefined };
        if (moving) {
            if (hit < 0) setMarks([...marks, mark]);
            select(i);
        }
        fail("");
        drag.current = { point, frame, mark, index: i };
        e.currentTarget.setPointerCapture(e.pointerId);
    }
    function move(e: PointerEvent<HTMLCanvasElement>) {
        const d = drag.current;
        if (!d || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const p = position(e);
        if (expand) {
            setFrame({ ...frame, left: clamp(Math.round(d.frame.left + (p[0] - d.point[0]) * frame.width), frame.width - w), top: clamp(Math.round(d.frame.top + (p[1] - d.point[1]) * frame.height), frame.height - h) });
        } else if (d.mark) {
            const path = d.mark.path;
            if (path && path[0] === d.point && path.length < 256) d.mark = { ...d.mark, path: [...path, p] };
            else d.mark = { ...d.mark, to: p };
            const mark = d.mark;
            setMarks((prev) => prev.map((m, i) => (i === d.index ? mark : m)));
        }
    }
    function end() {
        const d = drag.current;
        drag.current = undefined;
        const path = d?.mark?.path;
        if (!d || !path || path[0] !== d.point) return;
        if (path.length < 3) {
            setMarks((old) => old.filter((_, i) => i !== d.index));
            select(0);
            return;
        }
        const at: EditPoint = [0, 0];
        for (const p of path) {
            at[0] += p[0] / path.length;
            at[1] += p[1] / path.length;
        }
        setMarks((old) => old.map((m, i) => (i === d.index ? { ...defaultMark(at, "lasso"), path } : m)));
    }
    function changeMark(patch: Partial<MotionMark>) {
        setMarks((old) => old.map((m, i) => (i === index ? { ...m, ...patch } : m)));
    }
    function option(key: string) {
        const item = choicesByKey.get(key);
        return <option key={key} value={key}>{item?.label || engines[key]}{item?.previewOnly && " · 快速预览"}</option>;
    }
    async function apply() {
        if (!image || !engine || submitting.current) return;
        submitting.current = true;
        setLoading("正在处理原图…");
        fail("");
        try {
            setChoices(old => ({ ...old, [action]: selected }));
            const output = await run(node, { action, engine, route, marks, prompt: action === "edit" ? "" : prompt, resolution: 0, limit, ...frame }, setLoading);
            if (output.length) close();
        } catch (e) {
            fail(e instanceof Error ? e.message : "图片编辑失败");
        } finally {
            submitting.current = false;
            setLoading("");
        }
    }
    const invalidFrame = expand && (frame.width < w || frame.height < h || (frame.width === w && frame.height === h));
    const needsInstruction = action === "edit" && !marks.some((m) => m.instruction.trim());
    const disabled = !image || !!loading || !engine || !!settings.issue || invalidFrame || needsInstruction;
    return render(
        <canvas ref={canvas} aria-label={moving ? "点选、圈选或拖动箭头" : expand ? "拖动原图调整扩展方向" : "编辑原图"} data-interactive={moving || expand} onPointerDown={down} onPointerMove={move} onPointerUp={end} onLostPointerCapture={end} />,
        <div className="mw-card smart-panel" data-canvas-wheel-scroll>
            <button disabled={!!loading} className="mw-subhead" aria-label="返回更多编辑" onClick={back}>
                <ArrowLeft />
                {layers ? "图层分解" : expand ? "扩图" : tool}
                <small>基础图层</small>
            </button>
            <fieldset disabled={!!loading}>
                {moving && (
                    <label className="smart-gif-toggle">
                        <input type="checkbox" checked={action === "animate"} onChange={(e) => { setGif(e.target.checked); fail(""); }} />
                        让这块动起来 · GIF
                    </label>
                )}
                <label>
                    处理方式
                    <select aria-label="处理方式" disabled={!models.length} value={selected} onChange={(e) => chooseEngine(e.target.value)}>
                        {!engine && <option value="" disabled>{detecting ? "正在检测可用模型…" : chosen ? "原模型不可用，请重新选择" : models.length ? "请选择处理方式" : "暂无可用的处理方式"}</option>}
                        {action === "animate" ? (["image", "video"] as const).map(kind => {
                            const keys = models.filter(key => choicesByKey.get(key)?.motionKind === kind);
                            return keys.length > 0 && <optgroup key={kind} label={kind === "image" ? "图片生成 GIF" : "视频生成 GIF"}>
                                {keys.map(option)}
                            </optgroup>;
                        }) : models.map(option)}
                    </select>
                </label>
                {action === "animate" && model && model.resolutions.length > 1 && <label>
                    {sizeLabel}
                    <select aria-label={sizeLabel} value={route?.resolution ?? ""} onChange={e=>setMotionSize(e.target.value)}>
                        {model.resolutions.map(value=><option key={value} value={value}>{value}</option>)}
                    </select>
                </label>}
                {engine === "edge" && <small>仅适合纯色背景，移除与四角相连的相近颜色。</small>}
                {installed.includes(engine) && <small>本机处理，不消耗积分。</small>}
                {action === "cutout" && !installed.includes("birefnet") && <LocalToolInstall id="cutout" disabled={!!loading} />}
                {layers && !installed.includes("birefnet-layers") && <LocalToolInstall id="layers" disabled={!!loading} />}
                {moving && !canSuggest && <details>
                    <summary>自动定位主体（可选）</summary>
                    <LocalToolInstall id="cutout" disabled={!!loading} />
                </details>}
                {available.isError && !expand && <small role="status">本机检测失败。<button type="button" onClick={() => void available.refetch()}>重新检测</button></small>}
                {action !== "cutout" && channels.loading && <small role="status">正在检查已接入模型的参考图能力…</small>}
                {action !== "cutout" && !channels.loading && (channels.browserIssue || channels.issue || !remote.length) && <small role="status">
                    {channels.browserIssue ? <BrowserBridgeHint issue={channels.browserIssue} />
                        : remote.length ? "部分渠道未能完成检测。" : action === "animate" ? "请接入支持参考图编辑或图生视频的模型。" : layers ? "当前未检测到可用的在线分层模型。" : "请接入支持参考图编辑的 CLI 或 API 模型。"}
                    <button type="button" onClick={() => channels.refresh()}>重新检测</button>
                </small>}
                {action === "cutout" && installed.includes(engine) && <p>自动识别主体，保留原始尺寸，输出透明 PNG。</p>}
                {expand && image && <FrameControls {...{ w, h, frame, setFrame }} />}
                {layers && engine !== "edge" && (
                    <>
                        <label>
                            图层上限
                            <select aria-label="图层上限" value={limit} onChange={(e) => setLimit(+e.target.value)}>
                                {[2, 3, 4, 5, 6].map((n) => (
                                    <option key={n} value={n}>
                                        {n} 层
                                    </option>
                                ))}
                            </select>
                        </label>
                        <small>按画面内容拆出背景和透明前景，每层保存为独立节点。</small>
                    </>
                )}
                {((layers && cloud) || expand || action === "animate") && (
                    <label>
                        指令（可选）
                        <textarea maxLength={900} rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={layers ? "例如，文字、花瓶和桌面分别成层" : expand ? "描述新增区域的内容" : "例如，微风吹过草穗，根部保持稳定"} />
                    </label>
                )}
                {image && cloud && (expand || action === "animate") &&
                    <VisualEditSuggestion node={node} expand={expand} marks={marks} frame={frame} width={w} height={h}
                        route={route} prompt={prompt} adopt={setPrompt} />}
                {moving && (
                    <>
                        <div>
                            {(["object", "area", "lasso"] as const).map((scope, i) => (
                                <button key={scope} disabled={scope === "object" && !canSuggest} aria-pressed={paint === scope} onClick={() => setPaint(scope)}>
                                    {["主体", "局部", "圈选"][i]}
                                </button>
                            ))}
                        </div>
                        <small>
                            {available.isLoading ? <span>正在检查本机主体识别…</span> : brush === "object" && tip} {paint === "lasso" ? "画圈后拖动编号调整方向。" : "点选画面或从编号拖出箭头。"}
                        </small>
                        <div>
                            {marks.map((_, i) => (
                                <button key={i} aria-pressed={index === i} aria-label={"标记 " + (i + 1)} onClick={() => select(i)}>
                                    {i + 1}
                                </button>
                            ))}
                            {current && (
                                <button
                                    aria-label="删除标记"
                                    onClick={() => {
                                        setMarks(marks.filter((_, i) => i !== index));
                                        select(0);
                                    }}
                                >
                                    <Trash2 />
                                </button>
                            )}
                        </div>
                        {current && (
                            <>
                                {current.scope === "area" && (
                                    <label>
                                        选区半径 <output>{Math.round(current.radius * 100)}%</output>
                                        <input type="range" min={2} max={50} value={current.radius * 100} onChange={(e) => changeMark({ radius: +e.target.value / 100 })} />
                                    </label>
                                )}
                                {action === "animate" && (
                                    <>
                                        <label>
                                            旋转 <output>{current.angle}°</output>
                                            <input type="range" min={-45} max={45} value={current.angle} onChange={(e) => changeMark({ angle: +e.target.value })} />
                                        </label>
                                        <div>
                                            {["向左", "向右", "上浮", "下沉"].map((title, i) => (
                                                <button key={title} onClick={() => changeMark({ to: [clamp(current.at[0] + [-0.08, 0.08, 0, 0][i]), clamp(current.at[1] + [0, 0, -0.07, 0.07][i])] })}>
                                                    {title}
                                                </button>
                                            ))}
                                        </div>
                                    </>
                                )}
                                {cloud && (
                                    <label>
                                        {action === "animate" ? "怎么动" : "局部修改指令"}
                                        <textarea
                                            maxLength={420}
                                            rows={3}
                                            value={current.instruction}
                                            onChange={(e) => changeMark({ instruction: e.target.value })}
                                            placeholder={action === "animate" ? "例如，帆船随风轻轻摇摆" : "例如，把壶身改成钴蓝色"}
                                        />
                                    </label>
                                )}
                            </>
                        )}
                        <small>{action === "edit" ? "按标记生成静态编辑图。" : !model ? "请选择图片或视频模型制作循环 GIF。"
                            : imageMotion ? "用原图生成一张动作关键帧，本机补帧合成循环 GIF。适合微风、轻摆等往复动作。"
                            : "用原图生成一段短视频，再检查运动和首尾衔接，导出循环 GIF。适合连续动作。"}</small>
                    </>
                )}
                {settings.issue && <small role="alert">{settings.issue}</small>}
                {route && <small>{[route.nativeMask && "蒙版编辑", route.ratio === "adaptive" || route.ratio === "auto" ? "跟随原图" : route.ratio, route.resolution, route.duration && route.duration + " 秒", route.quality && "高画质", route.effort && "推理 " + route.effort].filter(Boolean).join(" · ")}</small>}
                {model && route && image && (action === "animate" && "provider" in model && (imageMotion || model.loopFrames)
                    ? <MotionCost model={model} route={route} />
                    : <small>将原图交给所选渠道处理一次。费用无法估算，以渠道报价为准。</small>)}
                {invalidFrame && <small>请增大宽度或高度，并确保原图能完整放入。</small>}
                {action === "edit" && engine && !marks.length && <small>请先在画面中标记要修改的区域。</small>}
                {needsInstruction && marks.length > 0 && <small>请填写至少一处局部修改指令。</small>}
                <button disabled={disabled} className="adjust-save" onClick={apply}>
                    {loading ? (
                        <>
                            <LoaderCircle className="animate-spin" />
                            {loading}
                        </>
                    ) : (
                        <>
                            {action === "animate" ? "生成 GIF" : action === "edit" ? "生成修改图" : layers ? "分解图层" : expand ? "开始扩图" : "一键抠图"}
                            <ArrowUpRight />
                        </>
                    )}
                </button>
                {error && <p role="alert">{error}</p>}
            </fieldset>
        </div>,
        frame.width / frame.height,
        !!loading,
    );
}

function FrameControls({ w, h, frame, setFrame }: { w: number; h: number; frame: EditFrame; setFrame: (f: EditFrame) => void }) {
    const [locked, lock] = useState(false);
    const [draftWidth, setWidth] = useState<string>();
    const [draftHeight, setHeight] = useState<string>();
    const ratio = useRef(frame.width / frame.height);
    function resize(width: number, height: number) {
        setFrame({ width, height, left: Math.floor((width - w) / 2), top: Math.floor((height - h) / 2) });
    }
    return (
        <>
            <small>
                原图尺寸　{w} × {h}
            </small>
            <div>
                <label>
                    宽度
                    <input
                        aria-label="扩图宽度"
                        type="number"
                        min={w}
                        value={draftWidth ?? frame.width}
                        onBlur={() => setWidth(undefined)}
                        onChange={(e) => {
                            setWidth(e.target.value);
                            const width = Math.round(+e.target.value);
                            if (width >= w && width <= 8192) resize(locked ? Math.max(width, Math.ceil(h * ratio.current)) : width, locked ? Math.max(h, Math.round(width / ratio.current)) : frame.height);
                        }}
                    />
                </label>
                <button
                    aria-label="锁定宽高比"
                    aria-pressed={locked}
                    onClick={() => {
                        ratio.current = frame.width / frame.height;
                        lock(!locked);
                    }}
                >
                    {locked ? <Lock /> : <LockOpen />}
                </button>
                <label>
                    高度
                    <input
                        aria-label="扩图高度"
                        type="number"
                        min={h}
                        value={draftHeight ?? frame.height}
                        onBlur={() => setHeight(undefined)}
                        onChange={(e) => {
                            setHeight(e.target.value);
                            const height = Math.round(+e.target.value);
                            if (height >= h && height <= 8192) resize(locked ? Math.max(w, Math.round(height * ratio.current)) : frame.width, locked ? Math.max(height, Math.ceil(w / ratio.current)) : height);
                        }}
                    />
                </label>
            </div>
            <label>
                宽高比
                <select
                    value={
                        ["21:9", "16:9", "3:2", "4:3", "1:1", "4:5", "3:4", "2:3", "9:16"].find((label) => {
                            const [a, b] = label.split(":").map(Number);
                            return Math.abs(frame.width - (frame.height * a) / b) < 2;
                        }) ?? (Math.abs(frame.width - (frame.height * w) / h) < 2 ? "原比例" : "自定义")
                    }
                    onChange={(e) => {
                        const [a, b] = e.target.value.split(":").map(Number);
                        ratio.current = b ? a / b : w / h;
                        setFrame(expansionFrame(w, h, ratio.current));
                    }}
                >
                    {["自定义", "原比例", "21:9", "16:9", "3:2", "4:3", "1:1", "4:5", "3:4", "2:3", "9:16"].map((label) => (
                        <option key={label} disabled={label === "自定义"}>
                            {label}
                        </option>
                    ))}
                </select>
            </label>
            <small>拖动原图调整扩展方向。仅生成棋盘格区域，原图像素保持不变。</small>
        </>
    );
}
