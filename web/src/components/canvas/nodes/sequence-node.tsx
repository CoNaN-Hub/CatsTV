import { LocalToolInstall } from "@/components/local-tool-install";
import { computeSnap } from "@/lib/timeline/timeline-snap";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ArrowRight, ChevronDown, ChevronUp, Copy, Download, Eye, EyeOff, Magnet, Maximize, Pause, Play, Plus, Redo2, Scissors, SkipBack, SkipForward, Trash2, Undo2, Volume2, VolumeX, X } from "lucide-react";
import { CachedResourceImage } from "@/components/cached-resource-image";
import { useResourceVideoPlayback } from "@/hooks/use-resource-video-playback";
import { useTimelinePreviewPlayback } from "@/hooks/use-timeline-preview-playback";
import { getEditorCommandRegistry } from "@/lib/timeline/editor-commands";
import { resultSettings } from "@/lib/canvas/canvas-result-settings";
import { positionSequenceClip, arrangeSequence, hasSourceTracks, sequenceForPlayback, sequenceFromInputs, sequenceSource } from "@/lib/canvas/canvas-sequence";
import { cacheResourceObjectUrl } from "@/services/resource-blob-cache";
import type { CanvasNodeData } from "@/types/canvas";
import type { TimelineProject, TimelineClip } from "@/types/timeline";
import { useCanvasNodeActions } from "../canvas-node-action-context";
import { CanvasNodeGraphContext } from "../canvas-node-graph-context";
import { PlaybackRange, PlaybackSelect } from "./sequence-controls";
import { SequenceClipFrames } from "./sequence-clip-frames";
import { SequenceAssets } from "./sequence-assets";
import "./sequence-node.css";

function clock(ms: number) {
    return [Math.floor(ms / 60000), Math.floor(ms / 1000) % 60].map((n) => String(n).padStart(2, "0")).join(":");
}

function useSequenceDurations(sources: CanvasNodeData[]) {
    const [durations, set] = useState<Record<string, number>>({});
    useEffect(() => {
        let disposed = false;
        const players: HTMLMediaElement[] = [];
        for (const n of sources) {
            if (n.type === "image" || n.metadata?.durationMs) continue;
            const media = document.createElement(n.type === "video" ? "video" : "audio");
            players.push(media);
            media.preload = "metadata";
            media.onloadedmetadata = () => {
                if (disposed || !Number.isFinite(media.duration)) return;
                const ms = Math.round(media.duration * 1000);
                set((prev) => (prev[n.id] === ms ? prev : { ...prev, [n.id]: ms }));
            };
            const fallback = n.metadata?.content;
            const key = n.metadata?.storageKey;
            void (key ? cacheResourceObjectUrl(key) : Promise.resolve(fallback))
                .catch(() => fallback)
                .then((url) => {
                    if (!disposed && url) media.src = url;
                });
        }
        return () => {
            disposed = true;
            players.forEach((p) => {
                p.onloadedmetadata = null;
                p.removeAttribute("src");
                p.load();
            });
        };
    }, [sources]);
    return durations;
}

export function SequenceNodeContent({ node, readOnly }: { node: CanvasNodeData; readOnly?: boolean }) {
    const graph = useContext(CanvasNodeGraphContext);
    const actions = useCanvasNodeActions();
    const sources = useMemo(() => graph.getUpstreamNodes?.(node.id).filter(sequenceSource) ?? [], [node.id, graph.getUpstreamNodes]);
    const durations = useSequenceDurations(sources);
    const project = useMemo(() => sequenceFromInputs(sources, node.metadata?.sequenceTimeline, durations), [sources, node.metadata?.sequenceTimeline, durations]);
    const [mode, open] = useState<"inline" | "edit" | "fullscreen">("inline");
    const [picker, pick] = useState(false);
    const [playing, play] = useState(false);
    const [muted, mute] = useState(false);
    const [speed, rate] = useState(1);
    const [time, seek] = useState(0);
    const [selected, select] = useState("");
    const snap = !project.sequenceFree;
    const dragOffset = useRef(0);
    const [autoTrack, setAutoTrack] = useState(false);
    const [previewZoom, setPreviewZoom] = useState(100);
    const [previewVolume, setPreviewVolume] = useState(1);
    const [exportMenu, showExport] = useState(false);
    const [zoom, scale] = useState(1);
    const [collapsed, collapse] = useState(false);
    const [error, setError] = useState("");
    const [exportingDraft, setExportingDraft] = useState(false);
    const history = useRef<{ past: TimelineProject[]; future: TimelineProject[] }>({ past: [], future: [] });
    const video = useRef<HTMLVideoElement>(null);
    const visualRef = useRef<HTMLDivElement>(null);
    const editable = !readOnly && !node.metadata?.locked && !!graph.setClip;
    const inline = mode === "inline";
    const editing = mode === "edit";
    const { clips, durationMs, tracks } = project;
    const playback = useMemo(() => {
        const p = sequenceForPlayback(project);
        if (previewVolume !== 1) p.clips = p.clips.map((c) => ({ ...c, volume: (c.volume ?? 1) * previewVolume }));
        if (muted) p.tracks = p.tracks.map((t) => ({ ...t, muted: true }));
        return p;
    }, [project, muted, previewVolume]);
    // Use the same cut lengths as playback/export. Keep out-of-range clips
    // selectable at their original in-point without drawing a long unused tail.
    const visibleById = useMemo(() => new Map(playback.clips.map((c) => [c.id, c.durationMs])), [playback.clips]);
    const timelineMs = Math.max(durationMs + 3000, ...clips.map((c) => c.startMs + 1000));
    const tickSeconds = Math.max(Math.ceil(1 / zoom), Math.ceil(timelineMs / 1_000_000));
    const current = playback.clips.find((c) => c.kind !== "audio" && c.startMs <= Math.min(time, durationMs - 1) && c.startMs + c.durationMs > Math.min(time, durationMs - 1) && tracks.some((t) => t.id === c.trackId && t.visible !== false));
    const active = sources.find((n) => n.id === current?.nodeId);
    const clip = clips.find((c) => c.id === selected) ?? current ?? clips[0];
    const source = sources.find((s) => s.id === clip?.nodeId);
    const multi = hasSourceTracks(project);
    const sameLane = (a: TimelineClip, b: TimelineClip) => a.trackId === b.trackId || (multi && a.kind !== "audio" && b.kind !== "audio");
    const lane = clips.filter((c) => clip && sameLane(c, clip));
    const index = lane.findIndex((c) => c.id === clip?.id);
    const isVideo = current?.kind === "video";
    const media = useResourceVideoPlayback(active?.metadata?.storageKey || "", active?.metadata?.content || "", isVideo);
    const { syncVideoMetadata } = useTimelinePreviewPlayback({
        ...playback,
        nodes: sources,
        videoRef: video,
        activeVideoClipId: isVideo ? current.id : null,
        playheadMs: time,
        playing,
        playbackRate: speed,
        onPlayheadChange: seek,
        onRequestPause: () => play(false),
        onPlaybackError: setError,
    });
    const changeMode = (next: typeof mode) => {
        play(false);
        showExport(false);
        open(next);
    };
    async function exportDraft() {
        if (!editable || !clips.length || exportingDraft) return;
        play(false);
        setError("");
        setExportingDraft(true);
        try {
            const { exportJianyingDraft } = await import("@/services/sequence-draft");
            await exportJianyingDraft(node.title, project, sources);
        } catch (e) {
            setError(e instanceof Error ? e.message : "草稿导出失败");
        } finally {
            setExportingDraft(false);
        }
    }
    function output(download = false) {
        if (!editable || !clips.length) return;
        changeMode("inline");
        graph.exportSequence?.(node, project, download);
    }
    useEffect(() => {
        const commands = graph.sequenceCommands;
        commands?.set(node.id, (cmd) => (cmd === "edit" || cmd === "fullscreen" ? changeMode(cmd) : output(cmd === "download")));
        return () => {
            commands?.delete(node.id);
        };
    });
    useEffect(() => {
        if (time > durationMs) seek(durationMs);
        if (!durationMs) play(false);
    }, [time, durationMs]);
    const inputIds = JSON.stringify(sources.map((n) => n.id).sort());
    const pendingInputs = useRef<string | undefined>(undefined);
    useEffect(() => {
        if (pendingInputs.current !== inputIds) history.current = { past: [], future: [] };
        pendingInputs.current = undefined;
    }, [inputIds]);
    function save(p: TimelineProject, record = true) {
        if (!editable) return;
        play(false);
        if (record) history.current = { past: [...history.current.past.slice(-49), project], future: [] };
        const attached = new Set(sources.map((s) => s.id));
        const wanted = new Set(p.clips.map((c) => c.nodeId));
        if (JSON.stringify([...wanted].sort()) !== inputIds) {
            pendingInputs.current = JSON.stringify([...wanted].sort());
            for (const id of attached) if (!wanted.has(id)) graph.setClip?.(node.id, id, false);
            for (const id of wanted) if (!attached.has(id) && graph.getNode?.(id)) graph.setClip?.(node.id, id, true);
        }
        actions.updateMetadata?.(node.id, { sequenceTimeline: arrangeSequence(p) });
    }
    function undo(redo = false) {
        const { past, future } = history.current;
        const prev = (redo ? future : past).pop();
        if (prev) {
            (redo ? past : future).push(project);
            save(prev, false);
        }
    }
    function choose(c?: TimelineClip) {
        if (c) {
            select(c.id);
            seek(Math.min(c.startMs, durationMs));
        }
    }
    function reorder(from: string, to: string) {
        const next = clips.slice(),
            i = next.findIndex((c) => c.id === from),
            j = next.findIndex((c) => c.id === to);
        if (i < 0 || j < 0 || i === j || !sameLane(next[i], next[j])) return;
        next.splice(j, 0, ...next.splice(i, 1));
        save({ ...project, clips: next });
    }
    function modify(patch: Partial<TimelineClip>) {
        if (clip) save({ ...project, clips: clips.map((c) => (c.id === clip.id ? { ...c, ...patch } : c)) });
    }
    function remove() {
        if (!clip) return;
        play(false);
        save({ ...project, clips: clips.filter((c) => c.id !== clip.id) });
        select("");
    }
    const toggle = () => {
        setError("");
        select("");
        if (!playing && time >= durationMs) seek(0);
        play(!playing);
    };
    const transport = (
        <header>
            <time>
                {clock(time)} <span>/ {clock(durationMs)}</span>
            </time>
            <div>
                <button aria-label={inline ? "上一段" : "后退 0.5 秒"} disabled={!clips.length || (inline ? index <= 0 : time <= 0)} onClick={() => (inline ? choose(lane[Math.max(0, index - 1)]) : seek(Math.max(0, time - 500)))}>
                    <span>
                        <SkipBack />
                    </span>
                </button>
                <button aria-label={playing ? "暂停" : "播放"} disabled={!durationMs} className="seq-play" onClick={toggle}>
                    <span>{playing ? <Pause /> : <Play fill="currentColor" />}</span>
                </button>
                <button aria-label={inline ? "下一段" : "前进 0.5 秒"} disabled={!clips.length || (inline ? index >= lane.length - 1 : time >= durationMs)} onClick={() => (inline ? choose(lane[index + 1]) : seek(Math.min(durationMs, time + 500)))}>
                    <span>
                        <SkipForward />
                    </span>
                </button>
            </div>
            <div>
                {editable && (
                    <button aria-label="移除片段" disabled={!clip || (!selected && inline)} onClick={remove}>
                        <span>
                            <Trash2 />
                        </span>
                    </button>
                )}
                {!inline && (
                    <PlaybackRange
                        className="seq-volume"
                        aria-label="预览音量"
                        min={0}
                        max={1}
                        step={0.01}
                        value={muted ? 0 : previewVolume}
                        onChange={(e) => {
                            mute(false);
                            setPreviewVolume(+e.target.value);
                        }}
                    />
                )}
                <button aria-label={muted ? "取消静音" : "静音"} onClick={() => mute(!muted)}>
                    <span>{muted ? <VolumeX /> : <Volume2 />}</span>
                </button>
                {inline && editable && (
                    <button className="seq-edit" aria-label="去编辑" title="去编辑" onClick={() => changeMode("edit")}>
                        <Scissors />
                        <span>去编辑</span>
                    </button>
                )}
                {!inline && <PlaybackSelect label="播放速度" options={[0.5, 1, 1.5, 2]} value={speed} suffix="×" onChange={rate} />}
            </div>
        </header>
    );
    const add = editable && (
        <button
            aria-label="添加片段"
            className="seq-add"
            onClick={() => {
                play(false);
                pick(true);
            }}
        >
            <span>
                <Plus />
            </span>
            {!clips.length && <span>添加片段</span>}
        </button>
    );
    const stage = (
        <div className="seq-stage" style={{ "--seq-scale": inline ? 1 : previewZoom / 100 } as React.CSSProperties} ref={visualRef} onDoubleClick={() => (inline ? changeMode("fullscreen") : visualRef.current?.requestFullscreen())}>
            {isVideo ? (
                <video ref={video} src={media.url || undefined} playsInline preload="auto" onLoadedMetadata={syncVideoMetadata} onError={syncVideoMetadata} />
            ) : active ? (
                <CachedResourceImage storageKey={active.metadata?.storageKey || ""} src={active.metadata?.content} alt={active.title} />
            ) : (
                <span>{!durationMs ? "视频预览" : playback.clips.some((c) => c.kind !== "audio") ? "" : "音频"}</span>
            )}
            {(error || media.error) && <small role="alert">{error || media.error}</small>}
        </div>
    );
    function drop(e: React.DragEvent, target?: TimelineClip) {
        const id = e.dataTransfer.getData("application/x-sequence");
        const dragged = clips.find((c) => c.id === id);
        if (!dragged || !editable) return;
        e.preventDefault();
        e.stopPropagation();
        if (inline) {
            if (target) reorder(id, target.id);
            return;
        }
        let next = autoTrack && !multi ? arrangeSequence(project, true) : project;
        const row = e.currentTarget.closest(".seq-strip");
        if (!row) return;
        const pxPerMs = 0.08 * zoom;
        const candidateMs = (e.clientX - row.getBoundingClientRect().left - 160 - dragOffset.current) / pxPerMs;
        if (snap) {
            const others = clips.filter((c) => c !== dragged && sameLane(c, dragged));
            const before = others.find((c) => c.startMs + c.durationMs / 2 > candidateMs);
            const items = clips.filter((c) => c !== dragged);
            items.splice(before ? items.indexOf(before) : items.length, 0, dragged);
            next = arrangeSequence({ ...next, clips: items });
        } else {
            const { snappedMs } = computeSnap({ candidateMs, playheadMs: time, clips, excludeClipId: id, pxPerMs, thresholdPx: 8, enabled: e.shiftKey });
            next = positionSequenceClip(next, id, snappedMs);
        }
        save(next);
        select(id);
        seek(Math.min(next.durationMs, next.clips.find((c) => c.id === id)?.startMs || 0));
    }
    const tile = (c: TimelineClip) => {
        const n = sources.find((s) => s.id === c.nodeId);
        if (!n) return null;
        const used = visibleById.get(c.id) ?? 0;
        return (
            <button
                key={c.id}
                className="seq-tile"
                data-outside={!used || undefined}
                aria-label={n.title}
                aria-pressed={clip?.id === c.id && (!!selected || playing || editing)}
                title={n.title + " · " + clock(used) + (used !== c.durationMs ? " / 原长 " + clock(c.durationMs) : "")}
                style={inline ? { flex: Math.max(1, used) + " 1 0%" } : { width: (used || Math.min(1000, c.durationMs)) * 0.08 * zoom, left: 160 + c.startMs * 0.08 * zoom }}
                draggable={editable}
                onDragStart={(e) => {
                    e.stopPropagation();
                    dragOffset.current = e.clientX - e.currentTarget.getBoundingClientRect().left;
                    e.dataTransfer.setData("application/x-sequence", c.id);
                }}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => drop(e, c)}
                onClick={() => choose(c)}
                onDoubleClick={() => changeMode("edit")}
            >
                <SequenceClipFrames source={n} clip={c} visibleMs={used} timeline={!inline} zoom={zoom} />
                <time>{used ? clock(used) : "成片外"}</time>
            </button>
        );
    };
    const split = clip && Math.round(time) > clip.startMs && Math.round(time) < clip.startMs + clip.durationMs;
    function scrub(e: React.PointerEvent<HTMLDivElement>) {
        const pxPerMs = 0.08 * zoom;
        const candidateMs = (e.clientX - e.currentTarget.getBoundingClientRect().left) / pxPerMs;
        const { snappedMs } = computeSnap({ candidateMs, playheadMs: durationMs, clips, pxPerMs, thresholdPx: 7, enabled: snap });
        seek(Math.max(0, Math.min(durationMs, Math.round(snappedMs))));
    }
    function keepControls(e: React.SyntheticEvent) {
        if (!inline || picker || (e.target as Element).closest("button,select,input,video")) e.stopPropagation();
    }
    const receipt = source && resultSettings(source);
    const prompt = receipt?.prompt || "";
    return (
        <div
            className="seq-ui seq-inline"
            data-canvas-no-zoom
            onPointerDown={keepControls}
            onMouseDown={keepControls}
            onClick={keepControls}
            onWheel={(e) => {
                if (!inline || picker || (e.target as Element).closest(".seq-strip")) e.stopPropagation();
            }}
        >
            {inline && (
                <>
                    {transport}
                    <div className="seq-strip">
                        {!clips.length && <span>连线/拖入画布上的卡片，或者直接添加</span>}
                        {clips.map(tile)}
                        {add}
                    </div>
                    <div hidden={!playing && !error}>{stage}</div>
                </>
            )}
            {!inline &&
                createPortal(
                    <section
                        className="seq-ui seq-editor"
                        role="dialog"
                        aria-label="序列编辑器"
                        aria-modal="true"
                        data-canvas-keyboard-scope
                        onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === "Escape" && !picker) exportMenu ? showExport(false) : changeMode("inline");
                            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !(e.target as Element).closest("input,textarea,[contenteditable]")) {
                                e.preventDefault();
                                undo(e.shiftKey);
                                return;
                            }
                            if (e.code === "Space" && !e.repeat && !(e.target as Element).closest("input,button,select,textarea,video,[contenteditable]")) {
                                e.preventDefault();
                                toggle();
                            }
                        }}
                        tabIndex={-1}
                        ref={(el) => {
                            if (el && !el.contains(document.activeElement) && !picker) el.focus();
                        }}
                    >
                        <nav>
                            <button aria-label="关闭编辑器" onClick={() => changeMode("inline")}>
                                <X />
                            </button>
                            <strong>{node.title}</strong>
                            <PlaybackSelect label="预览缩放" options={[25, 50, 75, 100, 125, 150, 200]} value={previewZoom} suffix="%" onChange={setPreviewZoom} />
                            {editing && editable && (
                                <>
                                    <button aria-label="撤销" disabled={!history.current.past.length} onClick={() => undo()}>
                                        <Undo2 />
                                    </button>
                                    <button aria-label="重做" disabled={!history.current.future.length} onClick={() => undo(true)}>
                                        <Redo2 />
                                    </button>
                                    <button className="seq-primary" aria-expanded={exportMenu} onClick={() => showExport((v) => !v)}>
                                        <span>导出</span>
                                        <ChevronDown />
                                    </button>
                                    {exportMenu && (
                                        <div className="seq-exports">
                                            <select
                                                aria-label="输出尺寸"
                                                value={project.output?.width}
                                                onChange={(e) =>
                                                    save({
                                                        ...project,
                                                        output: { ...project.output, width: +e.target.value, height: Math.round((+e.target.value * 9) / 16) },
                                                    })
                                                }
                                            >
                                                <option value={1280}>720p</option>
                                                <option value={1920}>1080p</option>
                                            </select>
                                            <button disabled={!clips.length} onClick={() => output(true)}>
                                                <Download />
                                                下载
                                            </button>
                                            <LocalToolInstall id="draft">
                                                <button disabled={exportingDraft || !clips.length} onClick={exportDraft} title="打包可见轨道、剪辑点和原素材，解压到剪映草稿目录">
                                                    {exportingDraft ? "正在打包…" : "导出剪映草稿"}
                                                </button>
                                            </LocalToolInstall>
                                            <button className="seq-primary" disabled={!clips.length} onClick={() => output()}>
                                                导出为视频节点
                                            </button>
                                        </div>
                                    )}
                                </>
                            )}
                        </nav>
                        <main onPointerDown={() => showExport(false)}>
                            {stage}
                            {editing && source && clip && (
                                <aside>
                                    <strong>{source.title}</strong>
                                    <details>
                                        <summary>
                                            生成提示词 <span>{prompt || "暂无提示词"}</span>
                                        </summary>
                                        <p>{prompt || "暂无提示词"}</p>
                                        <button disabled={!prompt} aria-label="复制原始提示词" onClick={() => navigator.clipboard.writeText(prompt)}>
                                            <Copy />
                                            复制
                                        </button>
                                    </details>
                                    <strong>更多编辑</strong>
                                    {!snap && (
                                        <label>
                                            起点（秒）
                                            <input
                                                type="number"
                                                min="0"
                                                max="86400"
                                                step=".1"
                                                key={clip.id + "-start-" + clip.startMs}
                                                defaultValue={clip.startMs / 1000}
                                                onBlur={(e) => {
                                                    const next = positionSequenceClip(project, clip.id, +e.target.value * 1000);
                                                    const start = next.clips.find((c) => c.id === clip.id)?.startMs ?? clip.startMs;
                                                    e.target.value = String(start / 1000);
                                                    if (start !== clip.startMs) {
                                                        save(next);
                                                        seek(Math.min(next.durationMs, start));
                                                    }
                                                }}
                                            />
                                        </label>
                                    )}

                                    <label>
                                        时长（秒）
                                        <input
                                            type="number"
                                            step=".1"
                                            min=".1"
                                            key={clip.id + ":" + clip.durationMs}
                                            defaultValue={clip.durationMs / 1000}
                                            onBlur={(e) => {
                                                const max = clip.kind === "image" ? 3600000 : (clip.sourceDurationMs ?? clip.durationMs) - (clip.sourceStartMs || 0);
                                                const durationMs = Math.min(max, Math.max(100, Math.round(+e.target.value * 1000)));
                                                e.target.value = String(durationMs / 1000);
                                                if (durationMs !== clip.durationMs) modify({ durationMs });
                                            }}
                                        />
                                    </label>
                                    {clip.kind !== "image" && (
                                        <>
                                            <label>
                                                入点（秒）
                                                <input
                                                    type="number"
                                                    min="0"
                                                    step=".1"
                                                    key={clip.id + ":" + clip.sourceStartMs}
                                                    defaultValue={(clip.sourceStartMs || 0) / 1000}
                                                    onBlur={(e) => {
                                                        const end = clip.sourceDurationMs || clip.durationMs;
                                                        const start = Math.min(Math.max(0, end - 100), Math.max(0, Math.round(+e.target.value * 1000)));
                                                        e.target.value = String(start / 1000);
                                                        if (start !== (clip.sourceStartMs || 0)) modify({ sourceStartMs: start, durationMs: Math.min(clip.durationMs, end - start) });
                                                    }}
                                                />
                                            </label>
                                            <label>
                                                音量
                                                <PlaybackRange max={1} step={0.01} value={clip.volume ?? 1} onChange={(e) => modify({ volume: +e.target.value })} />
                                            </label>
                                        </>
                                    )}
                                    <div>
                                        <button disabled={index <= 0} onClick={() => reorder(clip.id, lane[index - 1].id)}>
                                            <ArrowLeft />
                                            前移
                                        </button>
                                        <button disabled={index >= lane.length - 1} onClick={() => reorder(clip.id, lane[index + 1].id)}>
                                            后移
                                            <ArrowRight />
                                        </button>
                                    </div>
                                    <details>
                                        <summary>更多信息</summary>
                                        <p>{receipt?.details.map(([k, v]) => k + "  " + v).join("\n")}</p>
                                        <p>成片使用 {(visibleById.get(clip.id) ?? 0) / 1000} 秒</p>
                                    </details>
                                    {actions.askAboutNode && (
                                        <button
                                            onClick={() => {
                                                changeMode("inline");
                                                actions.askAboutNode?.(source);
                                            }}
                                        >
                                            交给 Agent 处理
                                        </button>
                                    )}
                                </aside>
                            )}
                        </main>
                        {transport}
                        <PlaybackRange aria-label="播放位置" aria-valuetext={clock(time)} disabled={!durationMs} max={durationMs} value={time} onChange={(e) => seek(+e.target.value)} />
                        {editing && (
                            <>
                                <nav>
                                    <button
                                        disabled={!split || !editable}
                                        onClick={() =>
                                            save(
                                                getEditorCommandRegistry().apply(project, {
                                                    op: "splitClip",
                                                    payload: { id: clip.id, splitAtMs: Math.round(time) },
                                                }),
                                            )
                                        }
                                    >
                                        <Scissors />
                                        分割
                                    </button>
                                    <button aria-pressed={multi} title="每个素材独立成轨，画面依次播放，音频从起点同步混音" disabled={!editable || !clips.length} onClick={() => save(arrangeSequence(project, !multi))}>
                                        自动多轨
                                    </button>
                                    <button aria-pressed={autoTrack} disabled={!editable} onClick={() => setAutoTrack((v) => !v)} title="拖动片段时让不同素材自动分轨">
                                        拖拽时自动创建轨道
                                    </button>
                                    <button aria-pressed={snap} disabled={!editable} title="开启时紧密排列，关闭后可拖出空隙，按 Shift 临时吸附" onClick={() => save({ ...project, sequenceFree: snap })}>
                                        <Magnet />
                                        磁吸
                                    </button>
                                    {add}
                                    <button aria-label="恢复默认时间线缩放" onClick={() => scale(1)}>
                                        <Maximize />
                                    </button>
                                    <PlaybackRange aria-label="时间线缩放" aria-valuetext={Math.round(zoom * 100) + "%"} min={0.25} max={4} step={0.05} value={zoom} onChange={(e) => scale(+e.target.value)} />
                                    <button aria-label={collapsed ? "展开时间轴" : "收起时间轴"} onClick={() => collapse(!collapsed)}>
                                        {collapsed ? <ChevronUp /> : <ChevronDown />}
                                    </button>
                                </nav>
                                {!collapsed && (
                                    <div className="seq-tracks">
                                        <div style={{ width: timelineMs * 0.08 * zoom + 174 }}>
                                            <div
                                                className="seq-ruler"
                                                onPointerDown={(e) => {
                                                    e.currentTarget.setPointerCapture(e.pointerId);
                                                    play(false);
                                                    select("");
                                                    scrub(e);
                                                }}
                                                onPointerMove={(e) => {
                                                    if (e.currentTarget.hasPointerCapture(e.pointerId)) scrub(e);
                                                }}
                                            >
                                                {Array.from({ length: Math.ceil(timelineMs / (1000 * tickSeconds)) }, (_, i) => (
                                                    <span key={i} style={{ width: 80 * zoom * tickSeconds }}>
                                                        {clock(i * 1000 * tickSeconds)}
                                                    </span>
                                                ))}
                                            </div>
                                            {tracks
                                                .filter((t) => t.kind !== "subtitle")
                                                .map((t) => (
                                                    <div className="seq-strip" key={t.id} onDragOver={(e) => e.preventDefault()} onDrop={(e) => drop(e)}>
                                                        <div>
                                                            <span>{multi ? t.label : t.kind === "audio" ? "音频轨道" : "视频轨道"}</span>
                                                            {(["visible", "muted"] as const).map((k) => (
                                                                <button
                                                                    key={k}
                                                                    aria-label={k === "visible" ? "切换轨道可见性" : "切换轨道静音"}
                                                                    onClick={() =>
                                                                        save({
                                                                            ...project,
                                                                            tracks: tracks.map((row) => (row.id === t.id ? { ...row, [k]: k === "visible" ? row.visible === false : !row.muted } : row)),
                                                                        })
                                                                    }
                                                                >
                                                                    {k === "visible" ? t.visible === false ? <EyeOff /> : <Eye /> : t.muted ? <VolumeX /> : <Volume2 />}
                                                                </button>
                                                            ))}
                                                        </div>
                                                        {clips.filter((c) => c.trackId === t.id).map(tile)}
                                                    </div>
                                                ))}
                                            <i style={{ left: 160 + time * 0.08 * zoom }} />
                                        </div>
                                    </div>
                                )}
                            </>
                        )}
                    </section>,
                    document.body,
                )}
            {picker && <SequenceAssets node={node} sources={sources} close={() => pick(false)} />}
        </div>
    );
}
