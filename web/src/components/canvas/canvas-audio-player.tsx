import { useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { FastForward, LoaderCircle, Pause, Play, Rewind, Volume2, VolumeX } from "lucide-react";
import type { CanvasTheme } from "@/lib/canvas-theme";
import { AudioWaveform } from "./audio-waveform";
import { PlaybackRange, PlaybackSelect } from "./nodes/sequence-controls";
import { useAudioWaveform } from "./use-audio-waveform";
import { useCanvasNodeActions } from "./canvas-node-action-context";
import { CanvasNodeGraphContext } from "./canvas-node-graph-context";
import { MediaEditorShell, MediaInspector } from "./media-editor-shell";
import { canvasAudioPlayback, getCanvasAudioPlaybackSnapshot, seekCanvasAudio, stopCanvasAudio, subscribeCanvasAudioNode, toggleCanvasAudio } from "@/services/canvas-audio-playback";
import type { CanvasNodeData } from "@/types/canvas";
import "./canvas-audio-player.css";

function stopCanvasEvent(event: React.SyntheticEvent) {
    event.stopPropagation();
}

const playerEvents = {
    "data-canvas-no-drag": true,
    "data-canvas-no-zoom": true,
    onPointerDown: stopCanvasEvent,
    onMouseDown: stopCanvasEvent,
    onWheel: stopCanvasEvent,
    onClick: stopCanvasEvent,
    onDoubleClick: stopCanvasEvent,
};

function format(ms: number) {
    const s = Math.floor(Math.max(0, ms) / 1000);
    return String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
}

export function CanvasAudioPlayer({ node, theme, large = false, zoom = 100 }: { node: CanvasNodeData; theme?: CanvasTheme; large?: boolean; zoom?: number }) {
    const { updateMetadata } = useCanvasNodeActions();
    const subscribe = useCallback((fn: () => void) => subscribeCanvasAudioNode(node.id, fn), [node.id]);
    const get = useCallback(() => getCanvasAudioPlaybackSnapshot(node.id), [node.id]);
    const snapshot = useSyncExternalStore(subscribe, get, get);
    const m = node.metadata;
    const { source, decoded } = useAudioWaveform(node);
    const duration = snapshot.durationMs || decoded?.duration || source.durationMs || 0;
    const current = snapshot.currentTimeMs;
    const progress = duration ? Math.min(1, current / duration) : 0;
    const seek = (ms: number) => void seekCanvasAudio(node.id, Math.max(0, Math.min(ms, duration)), { ...source, durationMs: duration });
    const synced = useRef(0);
    const [volume, setVolume] = useState(1);
    const [rate, setRate] = useState(1);
    const name = node.title || "音频";
    const playing = snapshot.phase === "playing";
    useEffect(() => {
        if (!snapshot.durationMs || snapshot.durationMs === m?.durationMs || synced.current === snapshot.durationMs) return;
        synced.current = snapshot.durationMs;
        updateMetadata?.(node.id, { durationMs: snapshot.durationMs });
    }, [snapshot.durationMs, m?.durationMs, node.id, updateMetadata]);
    useEffect(() => () => stopCanvasAudio(node.id), [node.id, m?.content, m?.storageKey, large]);
    useEffect(() => {
        if (large || volume !== 1) canvasAudioPlayback.setControls(node.id, volume, rate);
    }, [large, node.id, volume, rate, snapshot.phase]);
    return (
        <div className={"canvas-audio" + (large ? " audio-large" : "")} style={{ color: theme?.node.text }} role="group" aria-label={name + "播放控件"}>
            <div
                className="audio-scrub"
                style={large ? { width: Math.max(25, zoom) + "%" } : undefined}
                {...playerEvents}
            >
                {decoded ? <AudioWaveform decoded={decoded} points={large ? Math.max(100, Math.round(zoom * 3)) : 104} progress={progress} /> : <div className="audio-line" />}
                {progress > 0 && progress < 1 && <span style={{ left: progress * 100 + "%" }} />}
                <input type="range" min="0" step="1" max={Math.max(duration, 1)} aria-label={name + "播放进度"} aria-valuetext={format(current)} value={Math.min(current, duration)} disabled={!duration} onChange={(e) => seek(+e.target.value)} />
            </div>
            <div className="audio-controls" {...playerEvents}>
                <time>
                    {format(current)} <span>/ {duration ? format(duration) : "--:--"}</span>
                </time>
                <div className="audio-transport">
                    <button aria-label="后退 5 秒" disabled={!current} onClick={() => seek(current - 5000)}>
                        <span>
                            <Rewind fill="currentColor" />
                        </span>
                    </button>
                    <button className="audio-play" aria-label={(playing ? "暂停" : "播放") + name} onClick={() => void toggleCanvasAudio(source)} disabled={!source.content && !source.storageKey}>
                        <span>{snapshot.phase === "loading" ? <LoaderCircle className="animate-spin" /> : playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}</span>
                    </button>
                    <button aria-label="前进 5 秒" disabled={current >= duration} onClick={() => seek(current + 5000)}>
                        <span>
                            <FastForward fill="currentColor" />
                        </span>
                    </button>
                </div>
                <div>
                    {large && (
                        <>
                            <PlaybackSelect label="播放速度" value={rate} options={[0.5, 0.75, 1, 1.25, 1.5, 2]} suffix="×" onChange={setRate} />
                            <PlaybackRange aria-label="音量" max={1} step={0.01} value={volume} onChange={(e) => setVolume(+e.target.value)} />
                        </>
                    )}
                    <button
                        aria-label={volume ? "静音" : "取消静音"}
                        onClick={() => {
                            const next = volume ? 0 : 1;
                            setVolume(next);
                            canvasAudioPlayback.setControls(node.id, next, rate);
                        }}
                    >
                        <span>{volume ? <Volume2 /> : <VolumeX />}</span>
                    </button>
                </div>
            </div>
            {snapshot.phase === "error" && <small role="alert">{snapshot.error || "音频播放失败"}</small>}
        </div>
    );
}

export function AudioWorkbench({ node, close, download }: { node: CanvasNodeData; close: () => void; download: () => void }) {
    const graph = useContext(CanvasNodeGraphContext);
    const actions = useCanvasNodeActions();
    const edit = actions.canEditGenerationInput?.(node)
        ? () => {
              close();
              actions.editGenerationInput?.(node);
          }
        : undefined;
    return (
        <MediaEditorShell
            node={node}
            title="音频"
            index={0}
            count={1}
            close={close}
            download={download}
            sidebar={
                <MediaInspector node={node} dimensions="" duration={node.metadata?.durationMs} inputs={graph.getUpstreamNodes?.(node.id) ?? []} edit={edit} initial="prompt" detail={null}>
                    <div className="mw-card mw-tools">
                        {edit && <button onClick={edit}>编辑生成提示词</button>}
                        <button onClick={download}>下载音频</button>
                    </div>
                </MediaInspector>
            }
        >
            {(view) => <CanvasAudioPlayer node={node} large zoom={view.zoom} />}
        </MediaEditorShell>
    );
}
