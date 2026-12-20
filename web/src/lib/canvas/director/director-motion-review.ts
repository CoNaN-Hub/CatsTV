import { Vector3 } from "three";

import type { DirectorCamera, DirectorScene } from "@/types/director";
import { interpolateDirectorTransform } from "./director-scene";
import { resolveDirectorCameraLocalFraming } from "./director-view-modes";

type Warning = { time: number; reason: string };
export type MotionReview = { times: number[]; warnings: Warning[]; samples: number };

function hasMotion(scene: DirectorScene, camera: DirectorCamera) {
    return camera.keyframes.length > 1 || scene.objects.some(o => o.visible && (
        o.keyframes.length > 1 || o.performance?.beats?.length || o.activeMotionClipId ||
        o.boneTracks?.some(t => t.keyframes.length > 1)
    ));
}

/** Check the same coordinate system, interpolation and follow targets used by the viewport.
 * Pixel-level issues still need the rendered frames. Limit work for long imported timelines. */
export function reviewDirectorMotion(scene: DirectorScene, cameraId: string, enabled = true): MotionReview {
    const camera = scene.cameras.find(c => c.id === cameraId);
    const shot = scene.shots.find(s => s.id === scene.activeShotId && s.cameraId === cameraId)
        ?? scene.shots.find(s => s.cameraId === cameraId) ?? scene.shots.find(s => s.id === scene.activeShotId);
    if (!enabled || !camera || !shot || !hasMotion(scene, camera) || !Number.isFinite(shot.duration) || shot.duration <= 0) {
        return { times: [0], warnings: [], samples: 0 };
    }
    const fps = shot.fps || 24;
    const last = Math.max(0, Math.ceil(shot.duration * fps) - 1);
    const steps = Math.min(last, 1800);
    const actors = scene.objects.filter(o => o.visible && (o.kind === "actor" || o.primitive === "character"));
    let previous: { position: Vector3; direction: Vector3; up: Vector3; fov: number; time: number } | undefined;
    let side = 0;
    const warnings: Warning[] = [];
    for (let i = 0; i <= steps; i++) {
        const time = Math.round(i * last / (steps || 1)) / fps;
        const view = resolveDirectorCameraLocalFraming(scene, camera, time);
        if (!view) throw new Error(`${camera.name} 在 ${time.toFixed(2)} 秒的取景无效，请检查摄影机轨迹。`);
        const position = new Vector3(...view.position);
        const direction = new Vector3(...view.target).sub(position).normalize();
        const up = new Vector3(...view.up);
        const warn = (reason: string) => {
            if (!warnings.some(w => w.reason === reason)) warnings.push({ time, reason });
        };
        if (previous) {
            const interval = time - previous.time;
            // Potential discontinuities only. A deliberate whip pan is not a failed render.
            if (position.distanceTo(previous.position) / interval > 8) warn("位移突变");
            if (Math.max(direction.angleTo(previous.direction), up.angleTo(previous.up)) / interval > Math.PI) warn("转向过快");
            if (Math.abs(view.fov - previous.fov) / interval > 60) warn("视角突变");
        }
        if (actors.length === 2) {
            const [a, b] = actors.map(o => interpolateDirectorTransform(o.transform, o.keyframes, time).position);
            const distance = ((b[0] - a[0]) * (position.z - a[2]) - (b[2] - a[2]) * (position.x - a[0]))
                / (Math.hypot(b[0] - a[0], b[2] - a[2]) || 1);
            if (Math.abs(distance) > 0.02) {
                if (side && side !== Math.sign(distance)) warn("双人对话越轴");
                side = Math.sign(distance);
            }
        }
        previous = { position, direction, up, fov: view.fov, time };
    }

    // Keep endpoints and evidence on both sides of a discontinuity. Fill temporal gaps,
    // preferring authored camera keys and actor reactions over arbitrary sample times.
    const frames = new Set([0, last]);
    const max = Math.min(6, last + 1);
    for (const w of warnings) {
        const frame = Math.round(w.time * fps);
        if (frames.size < max) frames.add(frame);
        if (frames.size < max && frame > 0) frames.add(frame - 1);
    }
    const events = [
        ...camera.keyframes.map(k => k.time),
        ...actors.flatMap(o => (o.performance?.beats ?? []).map(b => b.time + 0.35)),
    ].map(t => Math.round(t * fps)).filter(n => n > 0 && n < last);
    while (frames.size < max) {
        const ordered = [...frames].sort((a, b) => a - b);
        let gap = 0;
        let start = 0;
        for (let i = 1; i < ordered.length; i++) {
            if (ordered[i] - ordered[i - 1] > gap) {
                start = ordered[i - 1];
                gap = ordered[i] - start;
            }
        }
        const mid = start + gap / 2;
        const candidate = events.filter(n => Math.abs(n - mid) <= gap * 0.23)
            .sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid))[0];
        frames.add(candidate ?? Math.round(mid));
    }
    return { times: [...frames].sort((a, b) => a - b).map(n => n / fps), warnings, samples: steps + 1 };
}
