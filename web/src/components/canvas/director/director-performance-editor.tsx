import { useEffect, useRef, useState } from "react";
import { Button, InputNumber, Select } from "antd";
import { X } from "lucide-react";
import type { DirectorObject, DirectorPerformanceBeat as Beat } from "@/types/director";
import { DIRECTOR_KEYFRAME_EPSILON } from "@/lib/canvas/director/director-scene";
import { dialoguePose } from "@/lib/canvas/director/director-performance";
import { performanceActions as actions, performanceExpressions as expressions, buildVoiceCurve } from "@/lib/canvas/director/director-dialogue";
import { decodeAudioBufferFromVideoBlob } from "@/lib/canvas/extract-video-audio";

export function DirectorPerformanceEditor({ actor, time, duration, onUpdate }: {
    actor: DirectorObject; time: number; duration: number; onUpdate: (patch: Partial<DirectorObject>) => void;
}) {
    const beats = actor.performance?.beats ?? [];
    const disabled = !!actor.locked || !!actor.activeMotionClipId;
    const file = useRef<HTMLInputElement>(null);
    const decoding = useRef<AbortController | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    useEffect(() => {
        setBusy(false);
        setError("");
        return () => decoding.current?.abort();
    }, [actor.id, actor.performance, disabled, duration]);
    const extract = async (audio: File) => {
        decoding.current?.abort();
        decoding.current = new AbortController();
        const { signal } = decoding.current;
        setBusy(true);
        setError("");
        try {
            const buffer = await decodeAudioBufferFromVideoBlob(audio, { signal });
            if (signal.aborted) return;
            const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
            const voice = buildVoiceCurve(channels, buffer.sampleRate, time, duration);
            onUpdate({ performance: { beats, voice } });
        } catch {
            if (!signal.aborted) setError("未能提取口型，请使用含单人对白的音频。");
        } finally {
            if (!signal.aborted) setBusy(false);
        }
    };
    const existing = beats.findIndex(beat => Math.abs(beat.time - time) < DIRECTOR_KEYFRAME_EPSILON);
    const active = beats.findLastIndex(beat => beat.time <= time + DIRECTOR_KEYFRAME_EPSILON);
    const update = (next: Beat[]) => onUpdate({ performance: next.length ? { ...actor.performance, beats: next } : undefined });
    const patch = (index: number, change: Partial<Beat>) => update(beats.map((beat, i) => i === index ? { ...beat, ...change } : beat));
    const add = () => {
        const beat: Beat = { time, action: "listen", expression: beats[active]?.expression ?? "neutral" };
        update([...beats, beat].sort((a, b) => a.time - b.time));
    };
    return <section className="director-pose-section space-y-2" aria-label="对话表演">
        <div className="director-inspector-section-title flex items-center justify-between">
            <span>对话表演</span>
            <Button size="small" disabled={disabled || existing >= 0 || beats.length >= 32 || time > 60} onClick={add}>
                {existing >= 0 ? "已记录" : "+ 添加"} · {time.toFixed(2)} s
            </Button>
        </div>
        <p className="text-xs leading-[18px]">{disabled ? "请先解锁角色或停用动作片段。" :
            !dialoguePose(actor.pose ?? "stand") ? "当前姿势保留肢体动作，使用站姿可加入对话手势。" :
            "移动时间线添加表演，每段持续到下一标记。手动骨骼优先。"}</p>
        {beats.length > 0 && <div className="max-h-52 space-y-1 overflow-y-auto" data-canvas-wheel-scroll>
            {beats.map((beat, i) => <div key={beat.time} className="flex items-center gap-1 rounded py-1 text-xs"
                style={{ backgroundColor: i === active ? "var(--director-sequencer-border)" : undefined }}>
                <span className="w-10 shrink-0 text-center tabular-nums">{beat.time.toFixed(2)}</span>
                <Select size="small" className="min-w-0 flex-[1.2]" aria-label={beat.time + " 秒动作"}
                    disabled={disabled} value={beat.action} onChange={action => patch(i, { action })}
                    options={Object.entries(actions).map(([value, label]) => ({ value, label }))} />
                <Select size="small" className="min-w-0 flex-1" aria-label={beat.time + " 秒表情"}
                    disabled={disabled} value={beat.expression} onChange={expression => patch(i, { expression })}
                    options={Object.entries(expressions).map(([value, label]) => ({ value, label }))} />
                <button type="button" disabled={disabled} className="shrink-0 p-1" aria-label={"删除 " + beat.time + " 秒表演"}
                    onClick={() => update(beats.filter((_, j) => i !== j))}><X size={14} /></button>
            </div>)}
        </div>}
        {beats.length > 0 && <div className="space-y-1 text-xs">
            {active >= 0 && <label className="flex items-center justify-between">
                <span>{beats[active].time.toFixed(2)} s 表演强度</span>
                <InputNumber size="small" aria-label="当前表演强度" disabled={disabled}
                    value={beats[active].intensity ?? 0.82} min={0} max={1} step={0.05} precision={2}
                    onChange={intensity => { if (intensity != null) patch(active, { intensity }); }} />
            </label>}
            <input hidden type="file" accept="audio/*" ref={file} onChange={event => {
                const audio = event.target.files?.[0];
                event.target.value = "";
                if (audio && !disabled) void extract(audio);
            }} />
            <div className="flex items-center gap-2">
                <Button size="small" disabled={disabled || time >= duration} loading={busy} onClick={() => file.current?.click()}>
                    {actor.performance?.voice ? "替换对白口型" : "导入对白口型"}
                </Button>
                {actor.performance?.voice && <Button size="small" disabled={disabled || busy}
                    onClick={() => onUpdate({ performance: { beats } })}>清除口型</Button>}
            </div>
            <p>{actor.performance?.voice && "已导入 " + actor.performance.voice.start.toFixed(2) + " s 起的口型。"}
                从当前帧按音量控制开口，只保存曲线，不保存或播放音频。</p>
            {error && <p role="alert">{error}</p>}
        </div>}
    </section>;
}
