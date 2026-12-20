import { X } from "lucide-react";
import { useEffect, useState } from "react";
import type { DirectorReview, DirectorReviewFrame } from "@/lib/canvas/director/director-visual-review";

type SelectView = (id: string, time: number) => void;

function ViewButton({ frame, active, onSelect, index }: {
    frame: DirectorReviewFrame; active: boolean; onSelect: SelectView; index?: number;
}) {
    const [url, setUrl] = useState("");
    const file = index === undefined ? frame.file : frame.images[index];
    useEffect(() => {
        const src = URL.createObjectURL(file);
        setUrl(src);
        return () => URL.revokeObjectURL(src);
    }, [file]);
    const time = frame.motion.times[index ?? 0];
    const title = index === undefined ? frame.name : time.toFixed(2) + " s";
    return <button type="button" className="w-[92px] shrink-0 overflow-hidden rounded-md border p-0.5"
        style={{ borderColor: active ? "currentColor" : "transparent" }}
        aria-pressed={active} title={title} onClick={() => onSelect(frame.cameraId, time)}>
        {url && <img className="h-12 w-full object-contain" src={url} alt="" />}
        <span className="block truncate tabular-nums">{title}</span>
    </button>;
}

export function DirectorReviewReport({ report, activeCameraId, onSelectCamera, onClose, playhead }: {
    report: DirectorReview; activeCameraId?: string; onSelectCamera: SelectView; onClose: () => void; playhead: number;
}) {
    const current = report.frames.find(f => f.cameraId === activeCameraId);
    const count = report.frames.reduce((sum, frame) => sum + frame.images.length, 0);
    return <section className="director-agent-options director-review-report" aria-label="机位检查结果" data-canvas-wheel-scroll>
        <div className="flex items-center justify-between">
            <strong>已检查 {report.frames.length} 个机位 · {count} 帧</strong>
            <button type="button" aria-label="关闭检查结果" onClick={onClose}><X size={16} /></button>
        </div>
        <div className="flex gap-1 overflow-x-auto">
            {report.frames.map(f => <ViewButton key={f.cameraId} frame={f} active={f === current} onSelect={onSelectCamera} />)}
        </div>
        {current && current.images.length > 1 && <>
            <div>已检查 {current.motion.samples} 个轨迹位置 · 点下方画面定位</div>
            <div className="flex gap-1 overflow-x-auto">
                {current.motion.times.map((t, i) => <ViewButton key={t} frame={current} active={Math.abs(playhead - t) < 0.001}
                    index={i} onSelect={onSelectCamera} />)}
            </div>
        </>}
        <div className="max-h-28 overflow-y-auto leading-relaxed">
            {report.frames.flatMap(f => f.motion.warnings.map(w =>
                <button type="button" key={f.cameraId + w.reason} className="block text-left underline"
                    onClick={() => onSelectCamera(f.cameraId, w.time)}>
                    {f.name} · {w.time.toFixed(2)} 秒可能{w.reason}
                </button>))}
            <p>{report.notes.at(-1)}</p>
            {report.notes.length > 1 && <details><summary className="cursor-pointer">查看检查过程</summary>
                {report.notes.slice(0, -1).map((note, i) => <p key={i}>{i + 1}. {note}</p>)}
            </details>}
        </div>
    </section>;
}
