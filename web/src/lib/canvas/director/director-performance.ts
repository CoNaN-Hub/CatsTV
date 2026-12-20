import { voiceOpening } from "./director-dialogue";
import type { DirectorObject, DirectorPerformanceBeat, DirectorPose, DirectorVec3 } from "@/types/director";
import type { DirectorPoseTargets } from "./director-pose-solving";

const clamp = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (x: number) => clamp(x) ** 2 * (3 - 2 * clamp(x));
const bell = (x: number) => Math.exp(-x * x);
const idle: DirectorPerformanceBeat = { time: 0, action: "listen", expression: "neutral" };

// All channels are random-access functions of the playhead. Scrubbing, retakes
// and offline capture must yield the same pose even when frames are skipped.
export function sampleDirectorPerformance(actor: Pick<DirectorObject, "performance" | "id" | "actorPreset">, time: number) {
    const beats = actor.performance?.beats;
    if (!Array.isArray(beats) || !beats.length || !Number.isFinite(time)) return null;
    let current = -1;
    for (let i = 0; i < beats.length; i++) {
        if (!Number.isFinite(beats[i]?.time)) return null;
        if (beats[i].time <= time) current = i;
        else break;
    }
    const beat = beats[current] ?? idle;
    const prior = beats[current - 1] ?? idle;
    const duration = Math.max(0.01, (beats[current + 1]?.time ?? Infinity) - beat.time);
    const elapsed = time - beat.time;
    const weight = current === 0 && beat.time === 0 ? 1 : smooth(elapsed / Math.min(0.35, duration * 0.65));
    // At a medium shot, small motions disappear below the frame. Give
    // each action a readable onset, retaining the full 0–1 range.
    const strength = (b: DirectorPerformanceBeat) => {
        const amount = Number.isFinite(b.intensity) ? clamp(b.intensity!) : 0.82;
        return 0.52 * amount + 0.48 * smooth(amount / 0.24);
    };
    const blend = (select: (b: DirectorPerformanceBeat) => boolean) =>
        (select(beat) ? weight * strength(beat) : 0) + (select(prior) ? (1 - weight) * strength(prior) : 0);
    const expression = (name: DirectorPerformanceBeat["expression"]) => blend(b => b.expression === name);
    const smile = expression("smile");
    const concern = expression("concern");
    const surprise = expression("surprise");
    const thought = expression("thoughtful");
    const pause = blend(b => b.action === "pause");
    const listen = blend(b => b.action === "listen");
    const speaking = (b: DirectorPerformanceBeat) => b.action === "speak" || b.action === "gesture";
    const speech = blend(speaking);
    const phrase = Math.min(1, duration / 0.94);
    const pulse = (center: number, width: number) => bell((elapsed / phrase - center) / width) *
        smooth(elapsed / (0.12 * phrase)) * smooth((duration - elapsed) / (0.18 * phrase));
    const nod = beat.action === "nod" ? strength(beat) * (pulse(0.31, 0.16) + 0.32 * pulse(0.72, 0.14)) : 0;
    const accent = speaking(beat) ? strength(beat) * (pulse(0.54, 0.34) + pulse(1.6, 0.26) * 0.42) : 0;

    // Phase-offset the two performers so that blinks and breaths don't synchronize.
    let seed = 0;
    for (const char of actor.id) seed = (seed * 31 + char.charCodeAt(0)) % 997;
    const t = time + seed / 173;
    const breath = Math.sin(t * 1.83) * 0.72 + Math.sin(t * 2.43) * 0.28;
    const shift = Math.sin(t * 1.14) * 0.7 + Math.sin(t * 0.74) * 0.3;
    const blink = Math.max(bell(((t % 7.1) - 1.1) / 0.068), bell(((t % 7.1) - 4.21) / 0.078));
    const syllable = Math.sin(t * 12.3 + Math.sin(t * 6.4) * 0.74) ** 2;
    const mouth = speaking(beat) ? strength(beat) * smooth(elapsed / 0.09) * smooth((duration - elapsed) / 0.12)
        * (0.06 + syllable * (0.63 + 0.25 * Math.sin(t * 7.1))) : 0;
    const voice = voiceOpening(actor.performance?.voice, time);
    const jaw = clamp((voice === undefined ? mouth : 0.84 * voice) + 0.18 * surprise);
    const down = 0.17 * thought + 0.08 * concern + 0.14 * pause;
    const pitch = down + nod * 0.31 + accent * 0.085 - surprise * 0.1 - smile * 0.045 + 0.018 * breath + speech * Math.sin(t * 5.3) * 0.037;
    const yaw = 0.044 * shift + 0.125 * pause - 0.049 * accent + Math.sin(t * 3.8) * 0.028 * speech;
    const tilt = 0.08 * listen - 0.13 * concern + 0.072 * smile + 0.032 * shift - 0.06 * accent;
    const emphasis = blend(b => b.action === "gesture");
    const hand = clamp(0.56 * speech + 0.30 * emphasis + 0.35 * accent);
    return {
        jaw, blink, smile: smile - 0.52 * concern - 0.22 * thought,
        eyeOpen: clamp(1 - blink - 0.24 * smile - 0.27 * thought + 0.1 * surprise),
        gazeX: Math.tanh(Math.sin(t * 2.16) * 8) * 0.06 - yaw * 1.6,
        gazeY: -0.29 * pause - 0.28 * thought - 0.08 * concern + 0.29 * nod,
        brow: 0.79 * surprise + 0.35 * smile + 0.24 * accent - 0.19 * thought - 0.1 * blink,
        browTilt: 0.92 * concern + 0.35 * thought,
        pitch, yaw, tilt, breath, shift, hand, accent, speech, emphasis,
        forward: 0.082 + 0.045 * listen + 0.03 * concern + 0.087 * accent - 0.06 * surprise,
        lead: actor.actorPreset === "standard_female" ? "right" as const : "left" as const,
    };
}

export type PerformanceSample = NonNullable<ReturnType<typeof sampleDirectorPerformance>>;

export function dialoguePose(pose: DirectorPose) {
    return ["stand", "neutral", "think", "reach", "lean", "hands_hips", "arms_crossed", "wave"].includes(pose);
}

export function performanceTargets(original: DirectorPoseTargets, pose: DirectorPose, sample: PerformanceSample): DirectorPoseTargets {
    const { pitch, yaw, tilt, breath, shift, hand, accent, speech, emphasis, forward, lead } = sample;
    const head: DirectorVec3 = [pitch, yaw, tilt];
    const neck: DirectorVec3 = [pitch * 0.46 + 0.32 * forward, yaw * 0.4, tilt * 0.35];
    // Keep the existing limb constraints and trajectories for locomotion,
    // crouches, seats, props and all non-conversational poses.
    if (!dialoguePose(pose)) {
        const headOffset = original.torso?.head;
        const neckOffset = original.torso?.neck;
        return { ...original, torso: { ...original.torso,
            head: headOffset ? [head[0] + headOffset[0], head[1] + headOffset[1], head[2] + headOffset[2]] : head,
            neck: neckOffset ? [neck[0] + neckOffset[0], neck[1] + neckOffset[1], neck[2] + neckOffset[2]] : neck,
        } };
    }
    const side = lead === "right" ? 1 : -1;
    const wrist = (sign: number): DirectorVec3 => sign === side
        ? [sign * (0.214 - 0.087 * hand + 0.06 * emphasis - 0.035 * accent), 0.953 + 0.36 * hand + breath * 0.011, 0.146 + 0.16 * hand + 0.084 * accent]
        : [sign * (0.223 - 0.049 * speech), 0.945 + 0.116 * speech + 0.058 * accent - breath * 0.008, 0.11 + 0.127 * speech];
    return {
        ...original,
        torso: {
            hips: [0, -0.05 * shift, 0.016 * shift],
            spine: [forward * 0.45 + breath * 0.009, 0.048 * shift, 0.021 * shift],
            chest: [forward - breath * 0.021, side * (0.09 * hand - 0.048 * accent), 0.03 * shift],
            neck, head,
        },
        hands: { leftHand: wrist(-1), rightHand: wrist(1) },
        elbowPoles: { leftUpperArm: [-0.39, -1, -0.58], rightUpperArm: [0.39, -1, -0.58] },
        handStyle: "relaxed",
    };
}
