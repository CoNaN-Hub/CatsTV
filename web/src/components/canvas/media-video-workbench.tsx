import { LocalToolInstall } from "@/components/local-tool-install";
import { useContext, useEffect, useRef, useState } from "react";
import { App } from "antd";
import {
    ArrowLeft,
    AudioLines,
    ChevronRight,
    Columns3,
    Download,
    FileVideo,
    Languages,
    ListEnd,
    Lock,
    LockOpen,
    Maximize,
    PanelBottom,
    Pause,
    PictureInPicture,
    Play,
    Plus,
    RotateCcw,
    Rewind,
    FastForward,
    SquarePlus,
    Volume1,
    Volume2,
    VolumeX,
    X,
} from "lucide-react";
import { useResourceVideoPlayback } from "@/hooks/use-resource-video-playback";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { sequenceFromInputs } from "@/lib/canvas/canvas-sequence";
import { MediaEditorShell, MediaFrame, MediaInspector, MediaNumber, useEditSteps } from "./media-editor-shell";
import { EnhancePanel, ExtendPanel } from "./media-generation-panels";
import { CanvasNodeGraphContext } from "./canvas-node-graph-context";
import type { WorkbenchProps } from "./canvas-media-workbench";
import { SequenceThumb } from "./nodes/sequence-assets";
import { useVideoFilmstrip } from "./use-video-filmstrip";
import type { VideoFrameSettings } from "@/types/timeline";
import "./media-video-workbench.css";

const base: VideoFrameSettings = { x: 0, y: 0, sx: 100, sy: 100, angle: 0, fill: false };
type Cut = { id: string; frame: VideoFrameSettings };
const clock = (ms: number) => [Math.floor(ms / 60000), Math.floor(ms / 1000) % 60].map((n) => String(n).padStart(2, "0")).join(":");
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
function versions(node: CanvasNodeData, list: CanvasNodeData[]) {
    const root = node.metadata?.versionOfNodeId || node.id;
    return list.filter((v) => v.id === root || v.metadata?.versionOfNodeId === root);
}

export function VideoWorkbench(props: WorkbenchProps) {
    const { node } = props;
    const graph = useContext(CanvasNodeGraphContext);
    const list = graph.clipSources?.filter((n) => n.type === CanvasNodeType.Video) ?? [node];
    const [id, select] = useState(node.id);
    const current = list.find((n) => n.id === id) ?? node;
    const index = Math.max(
        0,
        list.findIndex((n) => n.id === current.id),
    );
    const steps = useEditSteps<Cut[]>([{ id: current.id, frame: base }], current.id);
    return <VideoSession steps={steps} key={current.id} {...props} node={current} index={index} list={list} select={select} />;
}

function VideoSession({ node, steps, list, select, index, close, download, edit, enhance, extend, audio }: WorkbenchProps & { steps: ReturnType<typeof useEditSteps<Cut[]>>; list: CanvasNodeData[]; index: number; select: (id: string) => void }) {
    const graph = useContext(CanvasNodeGraphContext);
    const { message } = App.useApp();
    const { value: cuts, change, undo, redo } = steps;
    const [position, seek] = useState(0);
    const [sizes, measure] = useState<Record<string, { width: number; height: number; duration: number }>>({});
    const [playing, play] = useState(false);
    const [speed, setSpeed] = useState(1);
    const [volume, sound] = useState(1);
    const [drawer, popup] = useState("");
    const [expanded, expand] = useState(false);
    const [panel, display] = useState("");
    const [packing, pack] = useState(false);
    const player = useRef<HTMLVideoElement>(null);
    const rail = useRef<HTMLDivElement>(null);
    const sources = cuts.map((c) => list.find((n) => n.id === c.id) ?? node);
    const project = sequenceFromInputs(sources, undefined, Object.fromEntries(Object.entries(sizes).map(([id, s]) => [id, s.duration])));
    const { durationMs, clips } = project;
    const time = Math.min(position, durationMs);
    const active = clips.findIndex((c) => time < c.startMs + c.durationMs);
    const i = active < 0 ? clips.length - 1 : active;
    const clip = clips[i],
        source = sources[i],
        meta = source.metadata;
    const cut = cuts[i];
    const width = even(sizes[node.id]?.width || node.metadata?.naturalWidth || 1280);
    const height = even(sizes[node.id]?.height || node.metadata?.naturalHeight || 720);
    const dimensions = (sizes[source.id]?.width || meta?.naturalWidth || width) + " × " + (sizes[source.id]?.height || meta?.naturalHeight || height);
    project.output = { ...project.output, width, height };
    clips.forEach((item, k) => {
        if (cuts[k].frame !== base) item.frame = cuts[k].frame;
    });
    const media = useResourceVideoPlayback(meta?.storageKey || "", meta?.content || "");
    const { frames } = useVideoFilmstrip(expanded ? media.url : "");
    const variants = versions(source, list);
    const inputs = graph.getUpstreamNodes?.(source.id) || [];
    const extracted = graph.canvas?.nodes.some((n) => n.metadata?.audioExtractSourceNodeId === source.id);
    const noAudio = extracted || meta?.videoHasAudio === false || meta?.hasAudio === false;
    const number = "片段 " + (i + 1);
    const f = cut.frame;
    const adjust = (patch: Partial<VideoFrameSettings>) => change(cuts.map((c, j) => (j === i ? { ...c, frame: { ...f, ...patch } } : c)));
    function jump(ms: number) {
        const next = Math.max(0, Math.min(durationMs, ms));
        if (next >= clip.startMs && next <= clip.startMs + clip.durationMs && player.current?.readyState) player.current.currentTime = (next - clip.startMs) / 1000;
        seek(next);
    }
    function toggle() {
        if (!playing && time >= durationMs - 10) jump(0);
        play(!playing);
        popup("");
    }
    useEffect(() => {
        const v = player.current;
        if (!v || !media.url) return;
        v.playbackRate = speed;
        v.volume = volume;
        if (!playing) v.pause();
        else
            void v.play().catch((error) => {
                if (error.name !== "AbortError" && player.current === v) play(false);
            });
    }, [media.url, speed, volume, playing]);
    useEffect(() => {
        if (media.error) play(false);
    }, [media.error]);
    const commit = (fn: (n: CanvasNodeData) => void) => {
        close();
        fn(source);
    };
    function choose(n: CanvasNodeData) {
        if (cuts.some((c) => c.id === n.id)) return;
        play(false);
        seek(durationMs);
        change([...cuts, { id: n.id, frame: base }]);
        popup("");
    }
    function version(n: CanvasNodeData) {
        if (cuts.some((c) => c.id === n.id)) return;
        play(false);
        seek(clip.startMs);
        change(cuts.map((c, j) => (j === i ? { ...c, id: n.id } : c)));
    }
    const ready = sources.every((n) => sizes[n.id]?.duration || n.metadata?.durationMs);
    const output = async (kind: "download" | "canvas" | "draft") => {
        if (!ready || packing) return;
        play(false);
        if (kind === "draft") {
            try {
                pack(true);
                const { exportJianyingDraft } = await import("@/services/sequence-draft");
                await exportJianyingDraft(node.title, project, sources);
            } catch (e) {
                message.error(e instanceof Error ? e.message : "导出失败");
            } finally {
                pack(false);
            }
        } else if (kind === "download" && cuts.length === 1 && f === base) download(source);
        else {
            graph.exportSequence?.(node, project, kind === "download");
            close();
        }
    };
    const options = (
        <>
            <div>
                片段 <span>{number}</span>
            </div>
            <div>
                时长 <span>{clock(durationMs)}</span>
            </div>
            <div>
                画面{" "}
                <span>
                    {width} × {height}
                </span>
            </div>
            <button disabled={!ready || packing} onClick={() => void output("download")}>
                <Download />
                下载…
            </button>
            <button disabled={!graph.exportSequence || !ready || packing} onClick={() => void output("canvas")}>
                <SquarePlus />
                添加到画布
            </button>
            <LocalToolInstall id="draft">
                <button disabled={!ready || packing} onClick={() => void output("draft")}>
                    <FileVideo />
                    导出到剪映
                </button>
            </LocalToolInstall>
        </>
    );
    const variantRow = (
        <div className="mw-variants">
            <div className="mw-row">
                <Columns3 />
                变体<small>{number}</small>
            </div>
            <div className="mw-thumbs">
                {variants.map((v, j) => (
                    <button key={v.id} aria-label={j ? "版本 " + (j + 1) : "原始版本"} aria-pressed={v.id === source.id} disabled={v.id !== source.id && cuts.some((c) => c.id === v.id)} onClick={() => version(v)}>
                        <SequenceThumb source={v} />
                    </button>
                ))}
            </div>
        </div>
    );
    const back = () => display("");
    const detail =
        panel === "frame" ? (
            <FramePanel frame={f} patch={adjust} back={back} name={number} width={width} height={height} />
        ) : panel === "enhance" ? (
            <EnhancePanel
                key={source.id}
                clip={number}
                node={source}
                width={sizes[source.id]?.width || width}
                height={sizes[source.id]?.height || height}
                back={back}
                enhance={(...args) => {
                    close();
                    enhance(...args);
                }}
            />
        ) : panel === "extend" ? (
            <ExtendPanel
                key={source.id}
                clip={number}
                node={source}
                duration={clip.durationMs}
                back={back}
                extend={
                    extend
                        ? (...args) => {
                              close();
                              extend(...args);
                          }
                        : undefined
                }
            />
        ) : undefined;
    const side = (
        <>
            {variantRow}
            <MediaInspector node={source} detail={detail} inputs={inputs} clip={number} dimensions={dimensions} duration={clip.durationMs} edit={() => commit(edit)}>
                <div className="mw-card mw-tools">
                    <h3>精修</h3>
                    <button onClick={() => display("frame")}>
                        <PictureInPicture />
                        位置与缩放
                        <ChevronRight />
                    </button>
                    <button onClick={() => display("enhance")}>
                        <span className="mw-hd">HD</span>增强
                        <ChevronRight />
                    </button>
                    <button disabled={!extend} onClick={() => display("extend")}>
                        <ListEnd />
                        延长
                        <ChevronRight />
                    </button>
                    <h3>音频</h3>
                    <button disabled={noAudio} title={extracted ? "此片段的音频已提取" : noAudio ? "此片段没有音频" : undefined} onClick={() => commit(audio)}>
                        <AudioLines />
                        提取音频
                    </button>
                    <button disabled title="暂无可用的翻配渠道">
                        <Languages />
                        翻配（暂无渠道）
                        <ChevronRight />
                    </button>
                </div>
            </MediaInspector>
        </>
    );
    const scrub = (x: number) => {
        const r = rail.current!.getBoundingClientRect();
        jump(((x - r.left) * durationMs) / r.width);
    };
    const restore = (fn?: () => void) =>
        fn
            ? () => {
                  play(false);
                  jump(0);
                  fn();
              }
            : undefined;
    const remain = list.filter((v) => !cuts.some((c) => c.id === v.id));
    return (
        <MediaEditorShell
            node={source}
            title="Video"
            close={close}
            index={index}
            count={list.length}
            previous={index ? () => select(list[index - 1].id) : undefined}
            next={index < list.length - 1 ? () => select(list[index + 1].id) : undefined}
            sidebar={side}
            exports={options}
            undo={restore(undo)}
            redo={restore(redo)}
            escape={drawer ? () => popup("") : panel ? back : undefined}
        >
            {(view) => (
                <div
                    className="mw-video"
                    style={{ height: "min(100%, calc(" + (100 * height) / width + "cqw + " + (expanded ? 127 : 99) + "px))" }}
                    onPointerDown={(e) => {
                        if (!(e.target as Element).closest(".mw-popup")) popup("");
                    }}
                >
                    <MediaFrame node={source} view={view} ratio={width / height}>
                        {media.url && (
                            <video
                                ref={player}
                                key={media.url}
                                src={media.url}
                                playsInline
                                preload="auto"
                                aria-label={source.title}
                                style={{ objectFit: f.fill ? "cover" : "contain", transform: "translate(" + (100 * f.x) / width + "%," + (100 * f.y) / height + "%) rotate(" + f.angle + "deg) scale(" + f.sx / 100 + "," + f.sy / 100 + ")" }}
                                onLoadedMetadata={(e) => {
                                    const v = e.currentTarget;
                                    if (!isFinite(v.duration)) return;
                                    v.currentTime = Math.min(v.duration, Math.max(0, (time - clip.startMs) / 1000));
                                    v.volume = volume;
                                    v.playbackRate = speed;
                                    measure((old) => ({ ...old, [source.id]: { width: v.videoWidth, height: v.videoHeight, duration: Math.round(v.duration * 1000) } }));
                                }}
                                onError={() => {
                                    if (!media.requestCompatible()) media.fail();
                                }}
                                onClick={() => {
                                    if (!view.pan) toggle();
                                }}
                                onTimeUpdate={(e) => {
                                    const v = e.currentTarget;
                                    if (playing && !v.seeking && !v.ended && !v.paused) seek(clip.startMs + Math.min(clip.durationMs - 1, v.currentTime * 1000));
                                }}
                                onEnded={() => {
                                    if (i === clips.length - 1) {
                                        play(false);
                                        seek(durationMs);
                                    } else seek(clips[i + 1].startMs);
                                }}
                            />
                        )}
                        {media.error ? (
                            <button className="mw-status" onClick={media.retry}>
                                {media.error} 重试
                            </button>
                        ) : (
                            (media.loading || !sizes[source.id] || packing) && <span className="mw-status">{packing ? "正在打包…" : "正在准备预览"}</span>
                        )}
                    </MediaFrame>
                    <div className="mw-timeline">
                        <div
                            className="mw-track"
                            ref={rail}
                            role="slider"
                            tabIndex={0}
                            aria-label="视频定位"
                            aria-valuenow={Math.round(time)}
                            aria-valuemin={0}
                            aria-valuemax={durationMs}
                            onKeyDown={(e) => {
                                if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
                                    e.stopPropagation();
                                    jump(time + (e.key === "ArrowLeft" ? -500 : 500));
                                }
                            }}
                            onPointerDown={(e) => {
                                e.currentTarget.setPointerCapture(e.pointerId);
                                play(false);
                                scrub(e.clientX);
                            }}
                            onPointerMove={(e) => {
                                if (e.currentTarget.hasPointerCapture(e.pointerId)) scrub(e.clientX);
                            }}
                        >
                            {clips.map((c, j) => (
                                <div key={c.id} className="mw-cut" data-active={j === i} style={{ width: (c.durationMs / durationMs) * 100 + "%" }}>
                                    {expanded && i === j && (
                                        <div>
                                            {frames.map((src, k) => (
                                                <img key={k} src={src} alt="" draggable={false} />
                                            ))}
                                        </div>
                                    )}
                                    <span>片段 {j + 1}</span>
                                </div>
                            ))}
                            <i style={{ left: (100 * time) / durationMs + "%" }} />
                        </div>
                        <div className="mw-popup">
                            <button aria-label="添加片段" className="mw-add" onClick={() => popup(drawer === "add" ? "" : "add")}>
                                <Plus />
                            </button>
                            {drawer === "add" && (
                                <div className="mw-menu mw-choices">
                                    <strong>从画布添加</strong>
                                    {remain.map((n) => (
                                        <button key={n.id} onClick={() => choose(n)}>
                                            <SequenceThumb source={n} />
                                            {n.title}
                                        </button>
                                    ))}
                                    {!remain.length && <span>没有其他视频</span>}
                                    {i > 0 && (
                                        <button
                                            onClick={() => {
                                                play(false);
                                                change(cuts.filter((c) => c !== cut));
                                                seek(0);
                                                popup("");
                                            }}
                                        >
                                            <X />
                                            移除当前片段
                                        </button>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                    <div className="mw-transport">
                        <div>
                            {clock(time)} <small>/ {clock(durationMs)}</small>
                        </div>
                        <div>
                            <button disabled={!time} aria-label="后退 0.5 秒" onClick={() => jump(time - 500)}>
                                <Rewind />
                            </button>
                            <button disabled={!media.url} className="mw-play" aria-label={playing ? "暂停" : "播放"} onClick={toggle}>
                                {playing ? <Pause /> : <Play />}
                            </button>
                            <button disabled={time >= durationMs} aria-label="前进 0.5 秒" onClick={() => jump(time + 500)}>
                                <FastForward />
                            </button>
                        </div>
                        <div>
                            <div className="mw-popup">
                                <button aria-label="播放速度" onClick={() => popup(drawer === "speed" ? "" : "speed")}>
                                    {speed}×
                                </button>
                                {drawer === "speed" && (
                                    <div className="mw-menu">
                                        {[0.5, 0.75, 1, 1.25, 1.5, 2].map((n) => (
                                            <button
                                                key={n}
                                                onClick={() => {
                                                    setSpeed(n);
                                                    popup("");
                                                }}
                                            >
                                                {n}×
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </div>
                            <div className="mw-popup">
                                <button aria-label="音量控制" onClick={() => popup(drawer === "volume" ? "" : "volume")}>
                                    {volume === 0 ? <VolumeX /> : volume < 0.5 ? <Volume1 /> : <Volume2 />}
                                </button>
                                {drawer === "volume" && (
                                    <div className="mw-menu">
                                        <input aria-label="音量" type="range" min="0" max="1" value={volume} step=".05" onChange={(e) => sound(+e.target.value)} />
                                    </div>
                                )}
                            </div>
                            <button aria-label={expanded ? "收起时间轴" : "展开时间轴"} aria-pressed={expanded} onClick={() => expand(!expanded)}>
                                <PanelBottom />
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </MediaEditorShell>
    );
}

function FramePanel({ frame, patch, back, name, width, height }: { frame: VideoFrameSettings; patch: (value: Partial<VideoFrameSettings>) => void; back: () => void; name: string; width: number; height: number }) {
    const [locked, lock] = useState(true);
    const field = (key: "x" | "y" | "sx" | "sy" | "angle", label: string, unit: string, min: number, max: number) => (
        <label>
            {label}
            <MediaNumber label={label + " " + unit} min={min} max={max} value={frame[key]} onChange={(next) => patch(locked && key === "sx" ? { sx: next, sy: next } : { [key]: next })} />
            {unit}
        </label>
    );
    return (
        <div className="mw-card mw-controls">
            <button className="mw-subhead" onClick={back} aria-label="返回更多编辑">
                <ArrowLeft />
                画面<small>{name}</small>
            </button>
            <h3>适配</h3>
            <div className="mw-ratios">
                {["适应", "填充"].map((s, i) => (
                    <button key={s} aria-pressed={frame.fill === !!i} onClick={() => patch({ fill: !!i })}>
                        <Maximize />
                        {s}
                    </button>
                ))}
            </div>
            <h3>
                位置
                <button aria-label="重置位置" onClick={() => patch({ x: 0, y: 0 })}>
                    <RotateCcw />
                </button>
            </h3>
            <div className="mw-pair">
                {field("x", "X", "px", -width, width)}
                {field("y", "Y", "px", -height, height)}
            </div>
            <h3>
                缩放
                <button
                    aria-label="锁定宽高比"
                    aria-pressed={locked}
                    onClick={() => {
                        lock(!locked);
                        if (!locked) patch({ sy: frame.sx });
                    }}
                >
                    {locked ? <Lock /> : <LockOpen />}
                </button>
                <button aria-label="重置缩放" onClick={() => patch({ sx: 100, sy: 100 })}>
                    <RotateCcw />
                </button>
            </h3>
            <div className="mw-pair">
                {field("sx", locked ? "缩放" : "横向", "%", 1, 300)}
                {!locked && field("sy", "纵向", "%", 1, 300)}
            </div>
            <h3>旋转</h3>
            <div className="mw-pair">{field("angle", "旋转", "°", -360, 360)}</div>
            <button onClick={() => patch(base)}>全部重置</button>
        </div>
    );
}
