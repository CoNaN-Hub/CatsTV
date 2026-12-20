import { useEffect, useRef, useState, type PointerEvent } from "react";
import { ArrowLeft, ArrowUpRight, LoaderCircle, Lock, LockOpen, Trash2 } from "lucide-react";
import type { CanvasNodeData } from "@/types/canvas";
import { scopedLocalStorage } from "@/lib/user-scope";
import { defaultMark, engines, expansionFrame, toolEngines, type EditFrame, type EditPoint, type ImageEdit, type ImageTool, type MotionMark } from "@/lib/canvas/image-edit";
import { suggestMotion, type RunImageEdit } from "@/services/canvas-image-edit";
import { readLayer } from "./canvas-image-layers";
import type { ReactNode } from "react";
import "./smart-image-editor.css";

type Props = { initial?: ImageEdit; initialEngine?: string; node: CanvasNodeData; tool: ImageTool; run: RunImageEdit; back: () => void; close: () => void; render: (preview: ReactNode, panel: ReactNode, ratio: number, busy: boolean) => ReactNode };
const clamp = (value: number, max = 1) => Math.min(max, Math.max(0, value));

export function SmartImageEditor({ initial, initialEngine, node, tool, run, back, close, render }: Props) {
    const models = toolEngines[tool];
    const preference = "image-editor-" + tool;
    const [engine, setEngine] = useState(() => models.find(key => key === (initial?.engine || initialEngine)) || models.find((key) => key === scopedLocalStorage.getItem(preference)) || models[0]);
    const gifEngine = useRef(engine === "flux" ? "banana" : engine);
    function chooseEngine(value: string) {
        if (value !== "flux") gifEngine.current = value;
        setEngine(value);
        scopedLocalStorage.setItem(preference, value);
        fail("");
    }
    const [image, setImage] = useState<HTMLImageElement>();
    const [frame, setFrame] = useState<EditFrame>({ width: 1, height: 1, left: 0, top: 0 });
    const [prompt, setPrompt] = useState(initial?.prompt ?? "");
    const [limit, setLimit] = useState(initial?.limit ?? 6);
    const [resolution, setResolution] = useState(initial?.resolution ?? 768);
    const [marks, setMarks] = useState<MotionMark[]>(initial?.marks ?? []);
    const [index, select] = useState(0);
    const [paint, setPaint] = useState<MotionMark["scope"]>("object");
    const [loading, setLoading] = useState("");
    const [error, fail] = useState("");
    const [tip, setTip] = useState("");
    const submitting = useRef(false);
    const canvas = useRef<HTMLCanvasElement>(null);
    const drag = useRef<{ point: EditPoint; frame: EditFrame; mark?: MotionMark; index: number } | undefined>(undefined);
    const expand = tool === "AI 扩图";
    const moving = tool === "动点做图";
    const layers = tool === "自动分层";
    const current = marks[index];
    const w = image?.naturalWidth || 1,
        h = image?.naturalHeight || 1;
    const cloud = engine === "banana" || engine === "codex";
    const action: ImageEdit["action"] = expand ? "expand" : layers ? "layers" : moving ? (engine === "flux" ? "edit" : "animate") : "cutout";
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
        if (moving && !initial?.marks.length) {
            setTip("正在识别可动主体…");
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
    }, [node.id, expand, moving, initial]);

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
            if (action === "animate") {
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
    async function apply() {
        if (!image || submitting.current) return;
        submitting.current = true;
        setLoading("正在处理原图…");
        fail("");
        try {
            const output = await run(node, { action, engine, marks, prompt, resolution, limit, ...frame }, setLoading);
            if (output.length) close();
        } catch (e) {
            fail(e instanceof Error ? e.message : "图片编辑失败");
        } finally {
            submitting.current = false;
            setLoading("");
        }
    }
    const disabled = !image || !!loading || (moving && !marks.length) || (expand && (frame.width < w || frame.height < h || (frame.width === w && frame.height === h))) || (action === "edit" && !marks.some((m) => m.instruction.trim()));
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
                        <input type="checkbox" checked={action === "animate"} onChange={(e) => chooseEngine(e.target.checked ? gifEngine.current : "flux")} />
                        让这块动起来 · GIF
                    </label>
                )}
                <label>
                    处理方式
                    <select aria-label="处理方式" value={engine} onChange={(e) => chooseEngine(e.target.value)}>
                        {models.map((key) => (
                            <option key={key} value={key}>
                                {engines[key]}
                            </option>
                        ))}
                    </select>
                </label>
                {engine === "edge" && <small>适合纯色背景，移除与四角相连的相近颜色。{layers && "生成前景和背景两层，主体处留透明空位。"}</small>}
                {engine === "mirror" && <small>镜像填充边缘，保留原图。需要生成新内容时可选择本机 AI 模型。</small>}
                {["isnet","separate","flux","lama"].includes(engine) && <small>需要本机 Atelier 图片服务和对应模型。</small>}
                {action === "cutout" && engine !== "edge" && <p>自动识别主体，保留原始尺寸，输出透明 PNG。</p>}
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
                {((layers && cloud) || (expand && engine === "flux")) && (
                    <label>
                        指令（可选）
                        <textarea maxLength={900} rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={layers ? "例如，文字、花瓶和桌面分别成层" : "描述新增区域的内容"} />
                    </label>
                )}
                {moving && (
                    <>
                        <div>
                            {(["object", "area", "lasso"] as const).map((scope, i) => (
                                <button key={scope} aria-pressed={paint === scope} onClick={() => setPaint(scope)}>
                                    {["主体", "局部", "圈选"][i]}
                                </button>
                            ))}
                        </div>
                        <small>
                            {tip} {paint === "lasso" ? "画圈后拖动编号调整方向。" : "点选画面或从编号拖出箭头。"}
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
                                {(cloud || engine === "flux") && (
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
                        <small>{engine === "flux" ? "按标记生成静态编辑图。" : cloud ? "模型生成九帧序列，自动合成为循环 GIF。" : "自动分割选区、补全背景后，按箭头合成循环 GIF。"}</small>
                    </>
                )}
                {engine === "flux" && (
                    <label>
                        重绘分辨率
                        <select value={resolution} onChange={(e) => setResolution(+e.target.value)}>
                            {[512, 768, 1024].map((v) => (
                                <option key={v} value={v}>
                                    {v} px
                                </option>
                            ))}
                        </select>
                    </label>
                )}
                {cloud && <small>将把原图交给所选渠道处理一次，使用当前账号的生成额度。</small>}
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
