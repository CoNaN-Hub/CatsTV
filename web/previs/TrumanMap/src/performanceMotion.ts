import { CatmullRomCurve3, Vector3 } from "three";
import type { PerformanceClip } from "./performanceClips";

type Move = Extract<PerformanceClip, { kind: "move" }>;
export function easeMotion(t: number, easing?: Move["easing"]) {
  switch (easing) {
    case "easeIn": return t * t;
    case "easeOut": return t * (2 - t);
    case "easeInOut": return t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2;
    case "smoothstep": return t * t * (3 - 2 * t);
    default: return t;
  }
}

function createPath(clip: Move) {
  const points = clip.points.map(point => new Vector3(...point));
  if (clip.curve === "catmullRom" && points.length > 2) {
    const curve = new CatmullRomCurve3(points);
    return (t: number) => curve.getPointAt(t);
  }
  const lengths = [0];
  for (let i = 1; i < points.length; i++) lengths.push(lengths[i - 1] + points[i].distanceTo(points[i - 1]));
  return (t: number) => {
    const distance = lengths.at(-1)! * t;
    let i = 1;
    while (i < points.length - 1 && distance > lengths[i]) i++;
    const span = lengths[i] - lengths[i - 1];
    return points[i - 1].clone().lerp(points[i], span ? (distance - lengths[i - 1]) / span : 0);
  };
}

// Tracks are replaced on edit. Keep the arc-length table only for the lifetime of the clip.
const paths = new WeakMap<Move, ReturnType<typeof createPath>>();
export function movePosition(clip: Move, sourceTime: number) {
  let path = paths.get(clip);
  if (!path) { path = createPath(clip); paths.set(clip, path); }
  return path(easeMotion(sourceTime / clip.sourceDuration, clip.easing));
}
