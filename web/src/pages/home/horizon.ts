// One cell is a 2 CSS px square, independent of the display's device pixel ratio.
// Ordered thresholds keep the screen still while the light moves through it.
const bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const ink = [
    [14, 14, 14], [29, 29, 29], [50, 49, 48], [106, 99, 92], [177, 165, 149], [243, 233, 213],
];
const palette = new Uint8ClampedArray(256 * 16 * 4);
for (let light = 0; light < 256; light++) {
    const index = ink.findLastIndex(([value]) => value <= light);
    const low = ink[Math.max(0, index)];
    const high = ink[Math.min(ink.length - 1, index + 1)];
    for (let threshold = 0; threshold < 16; threshold++) {
        const color = (light - low[0]) * 16 > (threshold + .5) * (high[0] - low[0]) ? high : low;
        palette.set([...color, 255], (light * 16 + threshold) * 4);
    }
}
const pixels = new Uint32Array(palette.buffer);
const bell = (x: number) => Math.exp(-x * x);

export function makeHorizon(width: number, height: number, horizon: number, scale: number) {
    const frame = new ImageData(width, height);
    const data = new Uint32Array(frame.data.buffer);
    // The rail is 29 units tall. Keep the brightest strip immediately beneath the selected folder.
    const upper = Math.max(0, Math.floor(horizon - 165 * scale));
    const lower = Math.min(height, Math.ceil(horizon + 142 * scale));
    const count = width * Math.max(0, lower - upper);
    const pattern = new Uint8Array(count);
    const base = new Float32Array(count);
    const pool = new Float32Array(count);
    const waveX = new Float32Array(count);
    const waveY = new Float32Array(count);
    data.fill(pixels[14 * 16]);
    let seed = 715;
    for (let i = 0; i < count; i++) {
        const x = i % width;
        const y = Math.floor(i / width) + upper;
        const u = (x - width / 2) / scale;
        const v = (y - horizon) / scale;
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const grain = seed / 4294967296;
        pattern[i] = bayer[(x & 3) + (y & 3) * 4];

        // Backlit folds taper away from the selection. Keep the foreground dark for text.
        const distance = Math.abs(u);
        const edge = Math.min(1, distance / 124);
        const ridge = 14 - edge * (19 + 17 * Math.sin(u / 51 + .4) + 8 * Math.cos(u / 25));
        const offset = v - ridge;
        const fade = bell(u / 195) * bell(Math.max(0, v - 17) / 18);
        const veil = bell(offset / (14 + 13 * edge));
        const fold = bell(offset / (3 + 5 * edge));
        const haze = bell((v + 8) / 47);
        base[i] = fade * (54 * haze + 56 * veil + 52 * fold) * (.89 + grain * .22);
        pool[i] = 93 * bell(u / 65) * bell((v - 6) / 24)
            + 82 * bell(u / 52) * bell((v - 16) / 2.6);
        const phase = distance / 30 + offset / 12;
        const wave = fade * edge * (28 * veil + 22 * fold);
        waveX[i] = wave * Math.cos(phase);
        waveY[i] = wave * Math.sin(phase);
    }

    // Fine, subdued grain underneath the title.
    const dots: { index: number; strength: number; dx: number; dy: number }[] = [];
    const start = Math.ceil(horizon + 23 * scale);
    for (let y = start; y < height; y += 3) {
        const depth = (y - start) / (height - start);
        for (let x = ((y - start) / 3 % 2) * 2; x < width; x += 4) {
            const u = x / width * 2 - 1;
            const arc = depth + .16 * Math.cos(u * 4 + depth * 3);
            const envelope = Math.min(1, depth * 12) * bell(u / .33) * bell(depth / .76)
                * Math.min(1, (1 - depth) * 5);
            const strength = envelope * (1 - .7 * bell(u / .46) * bell((depth - .3) / .23));
            const phase = arc * 14 + u * 3;
            const index = y * width + x;
            dots.push({ index, strength, dx: Math.cos(phase), dy: Math.sin(phase) });
        }
    }

    // Project evenly spaced rows onto a receding plane. Interpolate between
    // pixels so slow motion remains visible on the low-resolution surface.
    const rows = Math.max(16, Math.round((height - start) / 7));
    const columns = Math.ceil(width / 8);
    const tones = Uint32Array.from({ length: 128 }, (_, i) =>
        0xff000000 | (14 + Math.round(i * .84)) << 16 | (14 + Math.round(i * .93)) << 8 | (14 + i));
    const paint = (j: number, intensity: number) => {
        data[j] = Math.max(data[j], tones[Math.round(intensity)]);
    };

    return (time: number, mouse: number, pulse: number) => {
        const angle = .71 * time + mouse * .4;
        const cos = .48 * Math.cos(angle);
        const sin = .48 * Math.sin(angle);
        const glow = .92 + .08 * Math.sin(time * .68) + pulse * .3;
        for (let i = 0, j = upper * width; i < count; i++, j++) {
            const light = base[i] + pool[i] * glow + waveX[i] * cos + waveY[i] * sin;
            data[j] = pixels[(Math.min(255, 14 + light) | 0) * 16 + pattern[i]];
        }

        const dotTime = time * .6;
        const dotAngle = .71 * dotTime + mouse * .4;
        const dotCos = .48 * Math.cos(dotAngle);
        const dotSin = .48 * Math.sin(dotAngle);
        data.fill(pixels[14 * 16], lower * width);
        for (const dot of dots) {
            const level = Math.round(14 + dot.strength * (25 + 35 * (dot.dx * dotCos + dot.dy * dotSin)));
            const color = (0xff000000 | (level - 2) << 16 | (level - 1) << 8 | level) >>> 0;
            data[dot.index] = Math.max(data[dot.index], color);
        }
        for (let row = 0; row < rows; row++) {
            const t = ((row + dotTime * .84) % rows) / rows;
            const zoom = 1 / (1 - .83 * t);
            const depth = .17 * t * zoom;
            const y = start + (height - start) * depth;
            const falloff = Math.min(1, t * 8, (1 - depth) * 4) * (.44 + .56 * bell((depth - .18) / .27));
            const spacing = 4 * zoom * (1 + .045 * Math.sin(dotTime * .87 - t * 8));
            const limit = Math.min(columns, Math.ceil(width / (2 * spacing)));
            for (let k = -limit; k <= limit; k++) {
                const x = width / 2 + k * spacing + mouse * depth * 4;
                if (x < 0 || x >= width - 1) continue;
                const u = (x / width - .5) * 2;
                const phase = dotTime * .72 + u * 7 - depth * 6;
                const py = y + (1 - depth) * (4 * Math.sin(phase) + 7 * (1 - u * u));
                if (py < 0 || py >= height - 1) continue;
                const level = falloff * (1 - .84 * bell(u / .36))
                    * (68 + 23 * Math.cos(phase) + 16 * Math.sin(k * 43 + row * 17));
                const fx = x % 1, fy = py % 1;
                const j = Math.floor(py) * width + Math.floor(x);
                paint(j, level * (1 - fx) * (1 - fy));
                paint(j + 1, level * fx * (1 - fy));
                paint(j + width, level * (1 - fx) * fy);
                paint(j + width + 1, level * fx * fy);
            }
        }
        return frame;
    };
}
