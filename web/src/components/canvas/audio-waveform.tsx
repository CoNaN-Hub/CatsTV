import { useId, useMemo } from "react";
import { audioWindow, type AudioEnvelope } from "@/lib/canvas/audio-peaks";

// A quadratic curve through adjacent midpoints keeps the envelope inside its
// sampled amplitude. The lower half is mirrored around the centre line.
function silhouette(samples: number[]) {
    const heights = samples.map((v) => Math.max(1, Math.round(v * 49)));
    let path = `M0,${50 - heights[0]}`;
    for (let i = 0; i < heights.length - 1; i++) {
        path += `Q${i + 0.5},${50 - heights[i]} ${i + 1},${50 - (heights[i] + heights[i + 1]) / 2}`;
    }
    const last = heights[heights.length - 1];
    path += `L${heights.length},${50 - last}V${50 + last}`;
    for (let i = heights.length - 1; i > 0; i--) {
        path += `Q${i + 0.5},${50 + heights[i]} ${i},${50 + (heights[i] + heights[i - 1]) / 2}`;
    }
    return path + `L0,${50 + heights[0]}Z`;
}

export function AudioWaveform({ decoded, startMs = 0, lengthMs = decoded.duration, points, progress = 0 }: { decoded: AudioEnvelope; startMs?: number; lengthMs?: number; points: number; progress?: number }) {
    const id = useId();
    const [outer, inner] = useMemo(() => {
        const samples = audioWindow(decoded, startMs, lengthMs, points);
        return [silhouette(samples.outer), silhouette(samples.inner)];
    }, [decoded, startMs, lengthMs, points]);
    return (
        <svg className="audio-wave" aria-label="音频波形" role="img" width="100%" height="100%" viewBox={`0 0 ${points} 100`} preserveAspectRatio="none">
            <defs>
                <linearGradient id={id}>
                    <stop offset={progress} stopColor="currentColor" />
                    <stop offset={progress} stopColor="currentColor" stopOpacity=".53" />
                </linearGradient>
            </defs>
            <path d={outer} fill="currentColor" opacity=".23" />
            <path d={inner} fill={`url(#${id})`} />
        </svg>
    );
}
