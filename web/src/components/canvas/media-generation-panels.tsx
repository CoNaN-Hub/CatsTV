import { useReferenceEditModel } from "./reference-edit-model";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, Plus, RotateCcw, Trash2 } from "lucide-react";
import { createDefaultUpscaleSettings } from "@/lib/canvas/canvas-upscale";
import { defaultLightingOptions, type CanvasImageLightingOptions } from "@/lib/canvas/canvas-lighting";
import { modelCompatibilityError } from "@/lib/model-selection";
import { modelCapabilityConfigFor } from "@/lib/model-capabilities";
import { videoDurationOptions } from "@/lib/model-capabilities-video";
import { availableUpscaleModesForMedia, getUpscaleCapabilities, type UpscaleCapabilities } from "@/services/api/media-upscale";
import { isActiveCatsTVChannel, modelOptionLabel, selectableModelsByCapability, useEffectiveConfig } from "@/stores/use-config-store";
import { LocalImageUpscale } from "@/components/local-image-upscale";
import type { LocalResize } from "@/lib/canvas/image-edit";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { CanvasAngleScene } from "./canvas-angle-scene";
import { readLayer } from "./canvas-image-layers";
import type { WorkbenchProps } from "./canvas-media-workbench";
import "./media-generation-panels.css";

const LightSphere = lazy(() => import("./canvas-node-lighting-dialog").then((module) => ({ default: module.LightingSphereControl })));
type PanelProps = { node: CanvasNodeData; back: () => void; clip?: string };
function Panel({ back, clip, title, children }: Pick<PanelProps, "back" | "clip"> & { title: string; children: ReactNode }) {
    return (
        <div className="mw-card mw-controls mw-generation">
            <button className="mw-subhead" aria-label="返回更多编辑" onClick={back}>
                <ArrowLeft />
                {title}
                <small>{clip || "基础图层"}</small>
            </button>
            {children}
        </div>
    );
}
const directions = [
    { label: "柔光", azimuth: 0, elevation: 30 },
    { label: "侧光", azimuth: 270, elevation: 0 },
    { label: "顶光", azimuth: 0, elevation: 80 },
    { label: "轮廓光", azimuth: 180, elevation: 20 },
];
const temperatures = [
    ["琥珀", 2000, "#ff913e"],
    ["钨丝", 3000, "#ffc180"],
    ["暖光", 4000, "#ffe0bc"],
    ["日光", 5600, "#ffffff"],
    ["冷光", 7000, "#cce2ff"],
    ["蓝天", 8000, "#98bfff"],
] as const;
const initialLight = { ...defaultLightingOptions, elevation: 30 };
export function LightPanel({ node, back, lighting }: PanelProps & Pick<WorkbenchProps, "lighting">) {
    const editor = useReferenceEditModel();
    const [lights, set] = useState<CanvasImageLightingOptions[]>([initialLight]);
    const [index, focus] = useState(0);
    const light = lights[index];
    const patch = (value: Partial<CanvasImageLightingOptions>) => set(lights.map((l, i) => (i === index ? { ...l, ...value } : l)));
    const apply = () => {
        const details = lights.map((l, i) => {
            const name = temperatures.find((t) => t[2] === l.lightColor);
            return "灯光 " + (i + 1) + "，方位角 " + l.azimuth + "°（正前方为 0°，右侧为 90°），仰角 " + l.elevation + "°，强度 " + l.brightness + "%，色温 " + name?.[1] + "K" + (l.rimLight ? "，增加轮廓光" : "");
        });
        lighting(node, light, ["仅调整原图的照明、阴影和反光，保持主体身份、姿势、场景布局和材质，不在画面加入灯具、文字或新物体。", ...details].join("\n"), editor.current);
    };
    return (
        <Panel back={back} title="打光">
            <div className="mw-light-tabs">
                {lights.map((_, i) => (
                    <button key={i} aria-pressed={index === i} onClick={() => focus(i)}>
                        灯光 {i + 1}
                    </button>
                ))}
                <button aria-label="重置灯光" onClick={() => patch(initialLight)}>
                    <RotateCcw />
                </button>
                <button
                    aria-label="添加灯光"
                    disabled={lights.length >= 3}
                    onClick={() => {
                        focus(lights.length);
                        set([...lights, initialLight]);
                    }}
                >
                    <Plus />
                </button>
                <button
                    aria-label="删除灯光"
                    disabled={lights.length === 1}
                    onClick={() => {
                        set(lights.filter((_, i) => i !== index));
                        focus(Math.max(index - 1, 0));
                    }}
                >
                    <Trash2 />
                </button>
            </div>
            <Suspense fallback={<small>载入灯光…</small>}>
                <LightSphere azimuth={light.azimuth} elevation={light.elevation} onAngleChange={(azimuth, elevation) => patch({ azimuth, elevation })} />
            </Suspense>
            <div className="mw-ratios">
                {directions.map(({ label, azimuth, elevation }) => (
                    <button key={label} aria-pressed={light.azimuth === azimuth && light.elevation === elevation} onClick={() => patch({ azimuth, elevation, rimLight: label === "轮廓光" })}>
                        {label}
                    </button>
                ))}
            </div>
            <h3>强度</h3>
            <div className="mw-ratios">
                {[25, 50, 75].map((brightness, i) => (
                    <button key={i} aria-pressed={light.brightness === brightness} onClick={() => patch({ brightness })}>
                        {["低", "中", "高"][i]}
                    </button>
                ))}
            </div>
            <h3>颜色</h3>
            <div className="mw-colors">
                {temperatures.map(([name, t, lightColor]) => (
                    <button key={t} title={name + " " + t + "K"} aria-label={name + "，" + t + "K"} aria-pressed={light.lightColor === lightColor} onClick={() => patch({ lightColor })} style={{ backgroundColor: lightColor }} />
                ))}
            </div>
            <label className="mw-check">
                轮廓光
                <input type="checkbox" role="switch" checked={light.rimLight} onChange={(e) => patch({ rimLight: e.target.checked })} />
            </label>
            {editor.picker}
            <button className="mw-primary" disabled={!editor.current} onClick={apply}>
                创建打光节点
            </button>
        </Panel>
    );
}
const angleDefaults = { horizontalAngle: -30, pitchAngle: 22.5, cameraDistance: 5, wideAngle: false };
export function AnglePanel({ node, back, angle, preview }: PanelProps & Pick<WorkbenchProps, "angle"> & { preview?: string }) {
    const editor = useReferenceEditModel();
    const [params, set] = useState(angleDefaults);
    const [resolved, load] = useState("");
    const src = preview || resolved;
    const [loadError, setLoadError] = useState("");
    const [retry, refresh] = useState(0);
    useEffect(() => {
        if (preview) return;
        load("");
        setLoadError("");
        let live = true;
        readLayer(node)
            .then((i) => {
                if (live) load(i.src);
            })
            .catch(() => {
                if (live) setLoadError("无法载入原图，请检查素材是否可用");
            });
        return () => {
            live = false;
        };
    }, [node.id, node.metadata?.storageKey, preview, retry]);
    const patch = (value: Partial<typeof params>) => set((s) => ({ ...s, ...value }));
    const range = (title: string, value: number, min: number, max: number, step: number, update: (x: number) => void) => (
        <label>
            {title}
            <output>
                {Number(value.toFixed(1))}
                {max > 10 ? "°" : ""}
            </output>
            <input type="range" aria-label={title} min={min} max={max} step={step} value={value} onChange={(e) => update(+e.target.value)} />
        </label>
    );
    return (
        <Panel back={back} title="多角度">
            <div className="mw-scene">
                <CanvasAngleScene
                    mode="camera"
                    rotate={params.horizontalAngle}
                    tilt={params.pitchAngle}
                    distance={params.cameraDistance}
                    imageSrc={src}
                    faceLabels={{ back: "后", right: "右", left: "左", top: "上", bottom: "下" }}
                    dirLabels={{ up: "上", down: "下", left: "左", right: "右" }}
                    onRotateChange={(horizontalAngle) => patch({ horizontalAngle })}
                    onTiltChange={(pitchAngle) => patch({ pitchAngle })}
                />
                <button aria-label="重置" onClick={() => set(angleDefaults)}>
                    <RotateCcw />
                </button>
            </div>
            {range("旋转", params.horizontalAngle, -180, 180, 1, (horizontalAngle) => patch({ horizontalAngle }))}
            {range("倾斜", params.pitchAngle, -60, 60, 0.5, (pitchAngle) => patch({ pitchAngle }))}
            {range("缩放", 5 - params.cameraDistance, -5, 4, 0.1, (value) => patch({ cameraDistance: 5 - value }))}
            <label className="mw-check">
                广角镜头
                <input type="checkbox" role="switch" checked={params.wideAngle} onChange={(e) => patch({ wideAngle: e.target.checked })} />
            </label>
            {!src && (loadError ? <p role="alert">{loadError} <button onClick={() => refresh(v => v + 1)}>重试载入</button></p> : <p role="status">正在读取原图…</p>)}
            {editor.picker}
            <button className="mw-primary" disabled={!src || !editor.current} onClick={() => angle(node, params, editor.current)}>
                {editor.current && !("provider" in editor.current) ? "生成新角度" : "创建多角度节点"}
            </button>
        </Panel>
    );
}
export function EnhancePanel({ node, back, clip, enhance, width, height, localResize, resizing }: PanelProps & Pick<WorkbenchProps, "enhance"> & { width: number; height: number; localResize?: (engine: LocalResize) => void; resizing?: boolean }) {
    const kind = node.type === CanvasNodeType.Video ? "video" : "image";
    const video = kind === "video";
    const [caps, save] = useState<UpscaleCapabilities>();
    const [error, fail] = useState("");
    const [model, pick] = useState("");
    const [factor, scale] = useState(2);
    const online = useEffectiveConfig().channels.some(isActiveCatsTVChannel);
    const [retry, refresh] = useState(0);
    useEffect(() => {
        if (!online) return;
        fail("");
        const abort = new AbortController();
        getUpscaleCapabilities(abort.signal)
            .then((c) => {
                if (!abort.signal.aborted) save(c);
            })
            .catch((e) => {
                if (!abort.signal.aborted) fail(e.message);
            });
        return () => abort.abort();
    }, [online, retry]);
    const models = availableUpscaleModesForMedia(online ? caps : undefined, kind).flatMap((cap) => (cap.modelOptions?.length ? cap.modelOptions : cap.models.map((m) => ({ id: m, label: m }))).map((m) => ({ ...m, cap })));
    const selected = models.find((m) => m.id === model) || models[0];
    const values = selected?.cap.fixedScale ? [selected.cap.fixedScale] : selected?.cap.scales.filter((n) => n > 1) || [];
    const mult = values.includes(factor) ? factor : values[0];
    function apply() {
        if (!mult || !selected) return;
        const settings = createDefaultUpscaleSettings();
        settings.scale = mult;
        Object.assign(settings[kind], { mode: selected.cap.mode, model: selected.id });
        enhance(node, settings);
    }
    return (
        <Panel back={back} title={video ? "增强" : "高清放大"} clip={clip}>
            <small>
                {video ? "源视频" : "原图尺寸"}　{width} × {height}
            </small>
            {localResize && <LocalImageUpscale busy={!!resizing} run={localResize} />}
            {selected ? (
                <>
                    <label>
                        模型选择
                        <select value={selected.id} onChange={(e) => pick(e.target.value)}>
                            {models.map((m) => (
                                <option key={m.id} value={m.id}>
                                    {m.label}
                                </option>
                            ))}
                        </select>
                    </label>
                    <h3>{video ? "分辨率" : "放大倍数"}</h3>
                    <div className="mw-ratios">
                        {values.map((n) => (
                            <button key={n} aria-pressed={n === mult} onClick={() => scale(n)}>
                                {video ? height * n + "p" : n + "×"}
                            </button>
                        ))}
                    </div>
                    {mult && (
                        <small>
                            {width * mult} × {height * mult}
                        </small>
                    )}
                </>
            ) : online ? (
                <p role="status">{error || (caps ? "暂无可用的云端放大模型" : "正在读取云端模型…")}
                    {(error || caps) && <button onClick={() => refresh(v => v + 1)}>重新读取</button>}
                </p>
            ) : video ? <p role="status">视频增强需要在「API 接入」连接云端超分服务。</p> : null}
            {selected && <button className="mw-primary" disabled={resizing || !mult} onClick={apply}>
                创建{video ? "增强" : "高清放大"}节点
            </button>}
        </Panel>
    );
}
export type ExtendOptions = { prompt: string; seconds: string; model: string; lastFrameMs?: number };
export function ExtendPanel({ node, clip, back, extend, duration }: PanelProps & Pick<WorkbenchProps, "extend"> & { duration: number }) {
    const config = useEffectiveConfig();
    const [prompt, write] = useState("");
    const [id, pick] = useState(node.metadata?.model || config.videoModel);
    const [length, change] = useState(8);
    const available = selectableModelsByCapability(config, "video");
    const supports = (operation: "extend" | "image_to_video") =>
        available.filter((m) => {
            const video = modelCapabilityConfigFor(config, m).video;
            if (!video?.operations?.includes(operation)) return false;
            return !modelCompatibilityError(config, m, {
                capability: "video",
                videoOperation: operation,
                input: { textCount: 1, imageCount: operation === "extend" ? 0 : 1, videoCount: operation === "extend" ? 1 : 0, audioCount: 0, characterCount: 0 },
            });
        });
    const direct = supports("extend");
    const byFrame = direct.length === 0;
    const models = byFrame ? supports("image_to_video") : direct;
    const model = models.includes(id) ? id : models[0];
    const profile = model && modelCapabilityConfigFor(config, model).video;
    const durations = profile ? videoDurationOptions(profile).filter((n) => n > 0) : [];
    const seconds = durations.includes(length) ? length : durations[0];
    return (
        <Panel back={back} title="延长片段" clip={clip}>
            <small>当前片段时长　{Number((duration / 1000).toFixed(2))} 秒</small>
            <label>
                新增时长
                <select disabled={!durations.length} value={seconds ?? ""} onChange={(e) => change(+e.target.value)}>
                    {!durations.length && <option value="">暂无可选时长</option>}
                    {durations.map((n) => (
                        <option key={n} value={n}>
                            {n} 秒
                        </option>
                    ))}
                </select>
            </label>
            <label>
                接下来发生什么？ <small>选填</small>
                <textarea value={prompt} onChange={(e) => write(e.target.value)} placeholder="自然延续当前动作与运镜" rows={4} />
            </label>
            <label>
                选择模型
                <select disabled={!model} value={model ?? ""} onChange={(e) => pick(e.target.value)}>
                    {!model && <option value="">暂无可用模型</option>}
                    {models.map((m) => (
                        <option key={m} value={m}>
                            {modelOptionLabel(config, m)}
                        </option>
                    ))}
                </select>
            </label>
            {!model && <small>当前渠道没有支持视频延长或末帧续写的模型</small>}
            {byFrame && model && <small>末帧续写会提取当前片段的最后一帧，用作下一段的首帧。</small>}
            <button className="mw-primary" disabled={!extend || !seconds} onClick={() => extend?.(node, { model, prompt: prompt.trim(), seconds: String(seconds), lastFrameMs: byFrame ? Math.max(0, Math.round(duration) - 1) : undefined })}>
                创建延长片段
            </button>
        </Panel>
    );
}
