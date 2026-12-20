import localforage from "localforage";

import type { CanvasSoundPreset } from "@/lib/canvas/canvas-behavior";
import { scopedStorageKey } from "@/lib/user-scope";
import type { GenerationTask } from "@/services/api/task-center";
import { useCanvasBehaviorStore } from "@/stores/canvas/use-canvas-behavior-store";

type SoundKind = "success" | "failure";
type Note = readonly [frequency: number, delay: number, duration: number];
const tones: Record<Exclude<CanvasSoundPreset, "custom"> | "failure", Note[]> = {
    crystal: [[1047, 0, 0.16], [1568, 0.09, 0.32]],
    droplet: [[784, 0, 0.35]],
    chime: [[659, 0, 0.22], [880, 0.09, 0.22], [1319, 0.18, 0.4]],
    ding: [[1397, 0, 0.45]],
    failure: [[587, 0, 0.18], [440, 0.14, 0.29]],
};
const customTaskSoundStorage = localforage.createInstance({ name: "CatsTV", storeName: "canvas_task_sound" });
const soundKey = () => scopedStorageKey("completion-sound");
let audioContext: AudioContext | undefined;

export async function saveCanvasTaskSound(file: File) {
    if (!file.type.startsWith("audio/") || file.size > 1024 * 1024 || !file.size) throw new Error("请选择 1 MB 以内的音频文件");
    const key = soundKey();
    const data = new Blob([await file.arrayBuffer()], { type: file.type });
    const context = getAudioContext();
    if (!context) throw new Error("当前设备无法播放自定义音频");
    try {
        await context.decodeAudioData(await data.arrayBuffer());
    } catch {
        throw new Error("无法读取该音频文件");
    }
    await customTaskSoundStorage.setItem(key, data);
    if (key === soundKey()) useCanvasBehaviorStore.getState().update({ soundPreset: "custom", soundCustomName: file.name });
}

function getAudioContext() {
    if (typeof AudioContext === "undefined") return undefined;
    return audioContext ??= new AudioContext();
}

export async function playCanvasTaskSound(kind: SoundKind = "success") {
    const { soundPreset, soundVolume } = useCanvasBehaviorStore.getState().settings;
    if (!soundVolume) return;
    const context = getAudioContext();
    if (!context) throw new Error("当前设备无法播放提示音");
    if (context.state === "suspended") await context.resume();
    const gain = (soundVolume / 100) ** 2;
    if (kind === "success" && soundPreset === "custom") {
        const file = await customTaskSoundStorage.getItem<Blob>(soundKey());
        if (!file) throw new Error("请重新选择自定义音频");
        const source = context.createBufferSource();
        const output = context.createGain();
        source.buffer = await context.decodeAudioData(await file.arrayBuffer());
        output.gain.value = gain;
        source.connect(output).connect(context.destination);
        source.start();
        return;
    }
    const notes = tones[kind === "failure" ? "failure" : soundPreset === "custom" ? "crystal" : soundPreset];
    const start = context.currentTime + 0.01;
    for (const [frequency, delay, duration] of notes) {
        const oscillator = context.createOscillator();
        const envelope = context.createGain();
        const at = start + delay;
        oscillator.type = "sine";
        oscillator.frequency.value = frequency;
        envelope.gain.setValueAtTime(0.0001, at);
        envelope.gain.exponentialRampToValueAtTime(Math.max(0.0001, gain * 0.28), at + 0.01);
        envelope.gain.exponentialRampToValueAtTime(0.0001, at + duration);
        oscillator.connect(envelope).connect(context.destination);
        oscillator.start(at);
        oscillator.stop(at + duration);
        oscillator.onended = () => { oscillator.disconnect(); envelope.disconnect(); };
    }
}

const recentTerminalTasks = new Set<string>();
let lastPlayback = -Infinity;
let batchSound: SoundKind | undefined;
let soundTimer: ReturnType<typeof setTimeout> | undefined;

export function observeCanvasGenerationSound(task: Pick<GenerationTask, "id" | "status" | "outcome" | "completedAt" | "updatedAt" | "updated_at">) {
    if (typeof document === "undefined") return;
    const settings = useCanvasBehaviorStore.getState().settings;
    if (!settings.soundEnabled) return;
    const outcome = task.outcome?.phase;
    const kind = outcome === "ready" || (!outcome && task.status === "succeeded") ? "success"
        : outcome === "failed" || (!outcome && task.status === "failed") ? "failure" : undefined;
    if (!kind || recentTerminalTasks.has(`${task.id}:${kind}`)) return;
    const endedAt = Date.parse(task.completedAt || task.updatedAt || task.updated_at || "");
    if (!Number.isFinite(endedAt) || Date.now() - endedAt > 30_000) return;
    recentTerminalTasks.add(`${task.id}:${kind}`);
    if (recentTerminalTasks.size > 512) recentTerminalTasks.delete(recentTerminalTasks.values().next().value!);
    if (kind === "failure" && !settings.soundFailure) return;
    batchSound = batchSound === "success" ? "success" : kind;
    soundTimer ??= setTimeout(() => {
        const next = batchSound;
        batchSound = undefined;
        soundTimer = undefined;
        const current = useCanvasBehaviorStore.getState().settings;
        if (!next || !current.soundEnabled || (next === "failure" && !current.soundFailure)) return;
        if (current.soundOnlyInBackground && document.visibilityState === "visible" && document.hasFocus()) return;
        if (performance.now() - lastPlayback < 1_500) return;
        // A browser may require a click before it lets background audio start.
        if (!audioContext || audioContext.state !== "running") return;
        lastPlayback = performance.now();
        void playCanvasTaskSound(next).catch(() => { /* Audio does not change task status or output. */ });
    }, 350);
}

export function enableCanvasTaskSoundOnUserGesture() {
    window.addEventListener("pointerup", unlockCanvasTaskSound, { passive: true, capture: true });
    window.addEventListener("keydown", unlockCanvasTaskSound, { capture: true });
}

export function unlockCanvasTaskSound() {
    if (!useCanvasBehaviorStore.getState().settings.soundEnabled) return;
    const context = getAudioContext();
    if (context?.state === "suspended") void context.resume().catch(() => {});
}
