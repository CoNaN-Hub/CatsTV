import { normalizeVideoFrameTimes } from "@/lib/canvas/canvas-video-frame";

export const MAX_TOOL_VIDEO_FRAMES = 30;

export function framesAtInterval(startMs: number, endMs: number, stepMs: number, durationMs: number, selected: readonly number[]) {
    const range = normalizeVideoFrameTimes([startMs, endMs], durationMs);
    const first = range[0];
    if (first === undefined || ![startMs, endMs, stepMs].every(Number.isFinite) || startMs < 0 || startMs > endMs || endMs > durationMs || stepMs < 1) {
        return { error: "请设置有效的起止时间和间隔。" };
    }
    const last = range[1] ?? first;
    const count = Math.floor((last - first) / stepMs) + 1;
    if (count <= MAX_TOOL_VIDEO_FRAMES) {
        const added = Array.from({ length: count }, (_, index) => first + index * stepMs);
        const times = normalizeVideoFrameTimes([...selected, ...added], durationMs);
        if (times.length <= MAX_TOOL_VIDEO_FRAMES) return { times };
    }
    return { error: `单次最多截取 ${MAX_TOOL_VIDEO_FRAMES} 帧。请缩短区间、增大间隔或移除部分标记。` };
}
