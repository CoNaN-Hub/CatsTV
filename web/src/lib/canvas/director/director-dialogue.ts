import { audioEnvelope } from "@/lib/canvas/audio-peaks";
import type { DirectorPerformanceBeat, DirectorVoiceCurve } from "@/types/director";

export const performanceActions: Record<DirectorPerformanceBeat["action"], string> = {
    speak: "说话", gesture: "手势发言", listen: "倾听", nod: "点头", pause: "停顿",
};
export const performanceExpressions: Record<DirectorPerformanceBeat["expression"], string> = {
    neutral: "自然", smile: "微笑", concern: "担心", surprise: "惊讶", thoughtful: "思索",
};

/** A compact mouth-opening curve, not speech recognition. No audio is stored on the scene. */
export function buildVoiceCurve(channels: Float32Array[], sampleRate: number, start: number, end: number): DirectorVoiceCurve {
    const length = Math.min(channels[0]?.length ?? 0, Math.floor((end - start) * sampleRate));
    if (!(length > 0) || !(sampleRate > 0)) throw new Error("请在镜头结束前选定对白起点。");
    const duration = length / sampleRate;
    const count = Math.min(1800, Math.ceil(duration * 30));
    const { power } = audioEnvelope(channels.map(c => c.subarray(0, length)), count);
    const rms = Array.from(power, value => Math.sqrt(value));
    const top = [...rms].sort((a, b) => b - a);
    const reference = Math.max(top[0] * 0.35, top[Math.floor(count * 0.05)]);
    if (!(reference > 0.0001)) throw new Error("没有读到有效声音，请选择单人对白。");
    const levels = rms.map((v, i) => {
        const amplitude = 0.56 * v + 0.22 * ((rms[i - 1] ?? 0) + (rms[i + 1] ?? 0));
        const relative = Math.max(0, Math.min(1, (amplitude / reference - 0.042) / 0.96));
        return Math.round(100 * relative ** 0.62);
    });
    return { start, duration, levels };
}

export function voiceOpening(curve: DirectorVoiceCurve | undefined, time: number) {
    if (!curve?.levels?.length || !(curve.duration > 0)) return undefined;
    const local = time - curve.start;
    if (local < 0 || local >= curve.duration) return 0;
    const frame = local * curve.levels.length / curve.duration - 0.5;
    const index = Math.floor(frame);
    const t = frame - index;
    const level = (curve.levels[index] ?? 0) * (1 - t) + (curve.levels[index + 1] ?? 0) * t;
    return Number.isFinite(level) ? Math.min(1, Math.max(0, level / 100)) : 0;
}
