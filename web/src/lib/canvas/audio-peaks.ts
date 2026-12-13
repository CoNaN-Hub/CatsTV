// Cache a pair of envelopes instead of decoded PCM. Combine channels by energy so
// stereo signals with opposite phases stay visible.
export function audioEnvelope(channels: Float32Array[], count: number) {
    const peaks = new Float32Array(count);
    const power = new Float32Array(count);
    for (const samples of channels) {
        for (let i = 0; i < count; i++) {
            let peak = peaks[i];
            let energy = 0;
            const start = Math.floor((i * samples.length) / count);
            const end = Math.floor(((i + 1) * samples.length) / count);
            for (let j = start; j < end; j++) {
                peak = Math.max(peak, Math.abs(samples[j]));
                energy += samples[j] * samples[j];
            }
            peaks[i] = peak;
            if (end > start) power[i] += energy / ((end - start) * channels.length);
        }
    }
    return { peaks, power };
}

export type AudioEnvelope = ReturnType<typeof audioEnvelope> & { duration: number };

function level(amplitude: number) {
    return Math.min(1, Math.sqrt(amplitude));
}

export function audioPeaks(channels: Float32Array[], count: number) {
    return Array.from(audioEnvelope(channels, count).peaks, level);
}

// Work in source time. Portions beyond EOF must stay silent, not stretch the
// samples that are available to cover the requested window.
export function audioWindow({ peaks, power, duration }: AudioEnvelope, startMs: number, lengthMs: number, count: number) {
    const outer: number[] = [];
    const inner: number[] = [];
    const scale = duration > 0 ? peaks.length / duration : 0;
    for (let i = 0; i < count; i++) {
        const from = (startMs + (lengthMs * i) / count) * scale;
        const to = (startMs + (lengthMs * (i + 1)) / count) * scale;
        let peak = 0,
            energy = 0;
        for (let j = Math.max(0, Math.floor(from)); j < Math.min(peaks.length, Math.ceil(to)); j++) {
            const weight = Math.min(to, j + 1) - Math.max(from, j);
            peak = Math.max(peak, peaks[j]);
            energy += power[j] * weight;
        }
        outer.push(level(peak));
        inner.push(to > from ? level(Math.sqrt(energy / (to - from))) : 0);
    }
    return { outer, inner };
}
