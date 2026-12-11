import { useRef, useState, type DragEvent, type ReactNode } from "react";
import { Button, InputNumber } from "antd";
import { Film, Plus, SkipBack, SkipForward, X } from "lucide-react";

import { formatVideoFrameTime, normalizeVideoFrameTimes } from "@/lib/canvas/canvas-video-frame";
import { framesAtInterval, MAX_TOOL_VIDEO_FRAMES } from "./video-frame-selection";

export function ToolVideoFrames({ previewUrl, sourceName, previewError, busy, sourceControls, onDropFile, onCapture }: {
    previewUrl: string;
    sourceName?: string;
    previewError: string;
    busy: boolean;
    sourceControls: ReactNode;
    onDropFile: (file: File) => void;
    onCapture: (timesMs: number[], durationMs: number) => void;
}) {
    const video = useRef<HTMLVideoElement>(null);
    const [duration, setDuration] = useState(0);
    const [playhead, setPlayhead] = useState(0);
    const [marks, setMarks] = useState<number[]>([]);
    const [playbackError, setPlaybackError] = useState(false);
    const [start, setStart] = useState(0);
    const [end, setEnd] = useState<number>();
    const [interval, setIntervalSeconds] = useState(1);
    const lastFrame = normalizeVideoFrameTimes([duration], duration)[0] ?? 0;
    const activeFrame = normalizeVideoFrameTimes([playhead], duration)[0] ?? 0;
    const ready = duration > 0 && !playbackError;
    const canAdd = ready && !busy && marks.length < MAX_TOOL_VIDEO_FRAMES;
    const batch = framesAtInterval(start * 1000, end === undefined ? lastFrame : end * 1000, interval * 1000, duration, marks);

    const seek = (time: number) => {
        if (!video.current || !ready) return;
        const target = Math.round(Math.min(lastFrame, Math.max(0, time)));
        video.current.pause();
        video.current.currentTime = target / 1000;
        setPlayhead(target);
    };
    const mark = (time: number) => {
        if (!canAdd) return;
        setMarks((previous) => normalizeVideoFrameTimes([...previous, time], duration));
    };
    const drop = (event: DragEvent) => {
        event.preventDefault();
        const file = event.dataTransfer.files[0];
        if (file && !busy) onDropFile(file);
    };

    return <section className="tools-frame-editor" aria-label="视频取帧工作台">
        {sourceName ? <div className="tools-frame-heading"><strong>{sourceName}</strong>{sourceControls}</div> : null}
        <div className="tools-frame-player" onDragOver={(event) => event.preventDefault()} onDrop={drop}>
            {previewUrl && !playbackError ? <video ref={video} src={previewUrl} controls playsInline preload="metadata" aria-label="取帧视频预览"
                onLoadedMetadata={({ currentTarget }) => setDuration(Number.isFinite(currentTarget.duration) ? Math.round(currentTarget.duration * 1000) : 0)}
                onTimeUpdate={({ currentTarget }) => setPlayhead(Math.round(currentTarget.currentTime * 1000))}
                onSeeked={({ currentTarget }) => setPlayhead(Math.round(currentTarget.currentTime * 1000))}
                onError={() => { setPlaybackError(true); setDuration(0); }} />
                : <div className="tools-stage-empty">
                    <Film size={32} aria-hidden="true" />
                    {previewError || playbackError ? <p role="alert">{previewError || "这段视频无法播放，请换一份素材。"}</p>
                        : <strong>{sourceName ? "正在读取视频…" : "选一段视频，标记要保留的画面"}</strong>}
                    {!sourceName ? sourceControls : null}
                </div>}
        </div>
        <div className="tools-film-strip">
            <div className="tools-film-axis">
                <div className="tools-film-ticks" aria-hidden="true" />
                <input type="range" min={0} max={lastFrame || 1} step={1} value={activeFrame}
                    aria-label="取帧时间轴" aria-valuetext={formatVideoFrameTime(activeFrame)} disabled={!ready || busy}
                    onChange={(event) => seek(Number(event.target.value))} />
                {lastFrame > 0 ? marks.map((time) => <span className="tools-film-mark" key={time} style={{ left: `${time / lastFrame * 100}%` }} aria-hidden="true" />) : null}
            </div>
            <div className="tools-film-controls">
                <div className="tools-film-readout">
                    <InputNumber aria-label="当前取帧时间（秒）" min={0} max={lastFrame / 1000} step={0.001} precision={3}
                        value={activeFrame / 1000} disabled={!ready || busy} onChange={(value) => { if (value !== null) seek(value * 1000); }} />
                    <span>/ {formatVideoFrameTime(duration)}</span>
                </div>
                <div className="tools-action-row">
                    <Button icon={<SkipBack size={16} />} disabled={!canAdd || marks.includes(0)} onClick={() => { seek(0); mark(0); }}>添加首帧</Button>
                    <Button icon={<Plus size={16} />} disabled={!canAdd || marks.includes(activeFrame)} onClick={() => mark(activeFrame)}>标记当前帧</Button>
                    <Button icon={<SkipForward size={16} />} disabled={!canAdd || marks.includes(lastFrame)} onClick={() => { seek(lastFrame); mark(lastFrame); }}>添加尾帧</Button>
                </div>
            </div>
        </div>
        <details className="tools-frame-range">
            <summary>按区间添加时间点</summary>
            <div className="tools-film-controls">
                <label className="tools-inline-field">起点（秒）<InputNumber aria-label="区间起点（秒）" value={start}
                    min={0} max={lastFrame / 1000} step={0.1} precision={3} disabled={!ready || busy} onChange={(value) => setStart(value ?? 0)} /></label>
                <label className="tools-inline-field">终点（秒）<InputNumber aria-label="区间终点（秒）" value={end ?? lastFrame / 1000}
                    min={0} max={lastFrame / 1000} step={0.1} precision={3} disabled={!ready || busy} onChange={(value) => setEnd(value ?? undefined)} /></label>
                <label className="tools-inline-field">间隔（秒）<InputNumber aria-label="区间间隔（秒）" value={interval}
                    min={0.05} step={0.25} precision={3} disabled={!ready || busy} onChange={(value) => setIntervalSeconds(value ?? 0)} /></label>
                <Button disabled={!ready || busy || !batch.times} onClick={() => { if (batch.times) setMarks(batch.times); }}>添加区间取帧点</Button>
            </div>
            {ready && batch.error ? <p role="status">{batch.error}</p> : null}
        </details>
        <div className="tools-frame-tray">
            <div>
                <h2>已标记 {marks.length} 帧</h2>
                {marks.length ? <ul aria-label="已标记的取帧点">
                    {marks.map((time) => <li key={time}>
                        <button type="button" disabled={busy} onClick={() => seek(time)}>{formatVideoFrameTime(time)}</button>
                        <button type="button" disabled={busy} aria-label={`移除 ${formatVideoFrameTime(time)}`}
                            onClick={() => setMarks((previous) => previous.filter((markTime) => markTime !== time))}><X size={14} /></button>
                    </li>)}
                </ul> : <p>拖动时间轴，标记一个或多个画面。</p>}
            </div>
            <Button type="primary" icon={<Film size={16} />} disabled={!ready || !marks.length || busy}
                onClick={() => onCapture(marks, duration)}>{marks.length ? `截取 ${marks.length} 帧` : "截取画面"}</Button>
        </div>
    </section>;
}
