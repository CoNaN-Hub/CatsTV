import type { DirectorVec3 } from "@/types/director";

// Plan validation also runs on the canvas, before the 3D workbench is loaded.
export function snapDirectorTime(time: number, fps: number) {
    const safeFps = fps > 0 ? fps : 24;
    return Math.max(0, Math.round(time * safeFps) / safeFps);
}

export function directorOffset(from: DirectorVec3, to: DirectorVec3): DirectorVec3 {
    return [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
}

function dot(a: DirectorVec3, b: DirectorVec3) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

// Position and target share easing. The relative view vector therefore sweeps a segment.
export function minimumAimLengthSquared(start: DirectorVec3, end: DirectorVec3) {
    const delta = directorOffset(start, end);
    const t = Math.max(0, Math.min(1, -dot(start, delta) / (dot(delta, delta) || 1)));
    const nearest: DirectorVec3 = [start[0] + delta[0] * t, start[1] + delta[1] * t, start[2] + delta[2] * t];
    return dot(nearest, nearest);
}
