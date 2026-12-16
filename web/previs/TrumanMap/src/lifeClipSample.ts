import { MathUtils } from "three";
import { getPerformanceClipDuration, getPerformanceClipSourceTime, type PerformanceClip } from "./performanceClips";
import type { LifeAction, LifeLibraryAnimation } from "./lifeObjectVisual";
import type { SkeletalMotionContext } from "./skeletalMotion";

type ActorClip = Extract<PerformanceClip, { kind: "move" | "pose" }>;
type Pose = { seconds: number; speed: number; action: LifeAction; motion?: SkeletalMotionContext; animation?: LifeLibraryAnimation };
export type LifeClipSample = { pose: Pose; from?: Pose; weight: number };

function sample(clip: ActorClip, elapsed: number): Pose {
  const time = getPerformanceClipSourceTime(clip, elapsed);
  if (clip.kind === "move") {
    let length = 0;
    for (let i = 1; i < clip.points.length; i++) {
      const a = clip.points[i - 1]!, b = clip.points[i]!;
      length += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    }
    const speed = length * clip.rate / clip.sourceDuration;
    return { seconds: time / clip.rate, speed, action: speed > 0.02 ? "walk" : "idle" };
  }
  return {
    seconds: time, speed: 0,
    action: clip.action === "observe" ? "alert" : clip.action === "wait" ? "idle" : clip.action ?? "idle",
    motion: clip.motion && { motion: clip.motion, time, duration: clip.motion.keyframes.at(-1)!.time },
    animation: clip.animation ? { name: clip.animation, time } : undefined,
  };
}

// 用实际进入当前步骤后的时间，导航延误不会提前播放下一段。前段在切点定格。
export function sampleLifeClip(clips: readonly PerformanceClip[], id: string, elapsed: number): LifeClipSample | undefined {
  const active = clips.filter((clip): clip is ActorClip => clip.enabled !== false && (clip.kind === "move" || clip.kind === "pose"))
    .sort((a, b) => a.start - b.start);
  const index = active.findIndex(clip => clip.id === id);
  const clip = active[index];
  if (!clip) return;

  const previous = active[index - 1];
  const duration = Math.min(getPerformanceClipDuration(clip), (active[index + 1]?.start ?? Infinity) - clip.start);
  const pose = sample(clip, Math.min(duration, elapsed));
  const fade = Math.min(clip.fade??0.18, duration / 2);
  if (!previous || elapsed >= fade || previous.start + getPerformanceClipDuration(previous) < clip.start - 0.001)
    return { pose, weight: 1 };
  return { pose, from: sample(previous, clip.start - previous.start), weight: MathUtils.smoothstep(elapsed, 0, fade) };
}
