import { expect, test } from "bun:test";
import { audioEnvelope, audioWindow } from "@/lib/canvas/audio-peaks";

test("cropped waveform uses source in-point and the visible length instead of spreading the whole track", () => {
    const data = new Float32Array(5300);
    data.fill(0.25, 1700, 2000);
    data.fill(1, 2300);
    const decoded = { ...audioEnvelope([data], 5300), duration: 53000 };
    expect(audioWindow(decoded, 17000, 6000, 6).outer).toEqual([0.5, 0.5, 0.5, 0, 0, 0]);
    expect(audioWindow(decoded, 20000, 3000, 3).inner).toEqual([0, 0, 0]);
    expect(audioWindow(decoded, 52000, 2000, 2).inner).toEqual([1, 0]);
});

test("anti-phase stereo keeps transients and the RMS layer across zoom levels", () => {
    const left = new Float32Array([1, 0, 0, 0, 0, 0, 0, 0]);
    const decoded = { ...audioEnvelope([left, left.map((x) => -x)], 4), duration: 80 };
    const whole = audioWindow(decoded, 0, 80, 2);
    expect(whole.outer).toEqual([1, 0]);
    expect(whole.inner[0]).toBeCloseTo(Math.sqrt(0.5));
    expect(audioWindow(decoded, 20, 20, 8).outer).toEqual(Array(8).fill(0));
    expect(audioWindow(decoded, 0, 10, 5).outer).toEqual(Array(5).fill(1));
});
