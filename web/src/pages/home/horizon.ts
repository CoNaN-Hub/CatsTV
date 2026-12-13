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
    const row = new Float32Array(width);
    const pattern = new Uint8Array(data.length);
    const dust = new Float32Array(data.length);
    // Repeatable, subtle imperfections in the mesh. Never randomize during a frame.
    let seed = 715;
    for (let i = 0; i < data.length; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        dust[i] = seed / 4294967296;
        pattern[i] = bayer[(i % width & 3) + (Math.floor(i / width) & 3) * 4];
    }
    const upper = Math.max(0, Math.floor(horizon - 165 * scale));
    const lower = Math.min(height, Math.ceil(horizon + 164 * scale));
    data.fill(pixels[14 * 16]);

    return (time: number, mouse: number) => {
        const center = Math.sin(time * .48) * .12 + mouse * .12;
        const flare = .78 + .16 * Math.cos(time * .68);
        for (let x = 0; x < width; x++) {
            const u = 2 * x / width - 1;
            row[x] = (129 + 24 * Math.sin(time * .6 + u * 5)) * bell((u - center) / .72)
                + 21 * bell((u + center) / 1.3);
        }
        for (let y = upper; y < lower; y++) {
            const v = (y - horizon) / scale;
            // Above the water, a diffuse dome narrows to a fine, hot rim.
            const sky = v < 0 ? bell((v + 17) / 53) : .9 * Math.exp(-v / 8);
            const rim = bell((v + 1) / 3) * .34;
            const reflection = v >= 0 ? bell(v / 19) : 0;
            const haze = v >= 0 ? .088 * bell(v / 87) : 0;
            const ripple = Math.sin(v * 2.8 - time * 2.3) + .55 * Math.cos(v * 4.1 - time * 1.8);
            const glint = center + .096 * Math.sin(v * .72 - time * .8);
            const spread = .28 + .13 * ripple;
            const floor = v > 0 ? bell((v - 23) / 31) : 0;
            const intensity = sky + rim + haze;
            const depth = Math.max(0, v) + 50;
            const phase = floor > .001 ? Math.log(depth) * 25 - time : 0;
            const angleStep = 12 / depth;
            for (let x = 0, i = y * width; x < width; x++, i++) {
                const u = 2 * x / width - 1;
                const d = dust[i];
                let light = row[x] * intensity;
                if (reflection > .001) {
                    const surface = Math.sin(u * 28 + v * 1.26 + time * 1.5) * .26
                        + Math.cos(u * 51 - v * .78 + time * .86) * .15;
                    light += reflection * (38 + 151 * flare + 53 * ripple) * bell((u - glint) / spread) * (.87 + surface);
                }
                if (floor > .001) {
                    // Project broken rows of points towards the viewer on either bank.
                    const angle = (x - width / 2) * angleStep;
                    const wave = Math.sin(u * 6 + time) * 1.4;
                    const band = Math.abs((Math.abs(phase + wave) % 1) - .5);
                    if (band < .12 && Math.abs(angle - Math.round(angle)) < .16 && d > .21) {
                        light += floor * (30 + d * 110) * Math.min(1, u * u * 3);
                    }
                }
                light += (d - .5) * Math.min(22, light * .32);
                data[i] = pixels[(Math.min(255, 14 + light) | 0) * 16 + pattern[i]];
            }
        }
        return frame;
    };
}
