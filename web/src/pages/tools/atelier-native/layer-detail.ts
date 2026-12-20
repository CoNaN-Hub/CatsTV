import { distanceFromCore } from "./layer-matting";

// Integrate exact pixel footprints. Sampling at pixel centres can miss an
// entire strand when the generated layer is several times the canvas size.
export function reduceLayer(input: ImageData, output: ImageData,
    strip = { fullHeight: input.height, start: 0, end: output.height }) {
    const { width, height, data } = output;
    const src = input.data;
    const sx = input.width / width, sy = strip.fullHeight / height;
    const offset = Math.floor(strip.start * sy);
    for (let y = strip.start; y < strip.end; y++) {
        const top = y * sy, bottom = Math.min(strip.fullHeight, (y + 1) * sy);
        for (let x = 0; x < width; x++) {
            const left = x * sx, right = Math.min(input.width, (x + 1) * sx);
            let red = 0, green = 0, blue = 0, alpha = 0;
            for (let v = Math.floor(top); v < bottom; v++) {
                const dy = Math.min(bottom, v + 1) - Math.max(top, v);
                for (let u = Math.floor(left); u < right; u++) {
                    const i = ((v - offset) * input.width + u) * 4;
                    if (!src[i + 3]) continue;
                    const a = src[i + 3] * dy * (Math.min(right, u + 1) - Math.max(left, u));
                    alpha += a;
                    red += src[i] * a;
                    green += src[i + 1] * a;
                    blue += src[i + 2] * a;
                }
            }
            if (!alpha) continue;
            const dest = (y * width + x) * 4;
            data[dest] = red / alpha;
            data[dest + 1] = green / alpha;
            data[dest + 2] = blue / alpha;
            data[dest + 3] = alpha / (sx * sy);
        }
    }
}

export type GuideBox = { x: number; y: number; width: number; height: number };

// A generated silhouette can miss hairs or cut slightly into the background.
// Only revisit a narrow band. Samples come from outside the band, so every
// candidate uses the unmodified source colours, even after earlier edits.
export function guideMaskEdges(source: ImageData, mask: Uint8ClampedArray, box: GuideBox) {
    const { width, height, data } = source;
    const radius = Math.min(6, Math.max(2, Math.round(Math.min(width, height) / 320)));
    const distance = new Uint8Array(width * height).fill(255);
    for (let p = 0; p < distance.length; p++) {
        const inside = mask[p] >= 128;
        if (p % width && (mask[p - 1] >= 128) !== inside) distance[p] = distance[p - 1] = 0;
        if (p >= width && (mask[p - width] >= 128) !== inside) distance[p] = distance[p - width] = 0;
    }
    distanceFromCore(distance, width);
    const reach = radius + 3;
    for (let y = box.y; y < box.y + box.height; y++) {
        for (let x = box.x; x < box.x + box.width; x++) {
            const p = y * width + x;
            if (distance[p] >= radius * 3 || data[4 * p + 3] < 255) continue;
            let fr = 0, fg = 0, fb = 0, fn = 0;
            let br = 0, bg = 0, bb = 0, bn = 0;
            for (let v = Math.max(0, y - reach); v <= Math.min(y + reach, height - 1); v += 2) {
                for (let u = Math.max(0, x - reach); u <= Math.min(x + reach, width - 1); u += 2) {
                    const q = v * width + u, j = 4 * q;
                    if (distance[q] < radius * 3 || data[j + 3] < 255) continue;
                    const weight = 1 / (1 + (u - x) ** 2 + (v - y) ** 2);
                    if (mask[q] >= 231) {
                        fn += weight;
                        fr += data[j] * weight;
                        fg += data[j + 1] * weight;
                        fb += data[j + 2] * weight;
                    } else if (mask[q] <= 24) {
                        bn += weight;
                        br += data[j] * weight;
                        bg += data[j + 1] * weight;
                        bb += data[j + 2] * weight;
                    }
                }
            }
            if (!fn || !bn) continue;
            const i = p * 4;
            const dr = fr / fn - br / bn, dg = fg / fn - bg / bn, db = fb / fn - bb / bn;
            const contrast = dr * dr + dg * dg + db * db;
            if (contrast < 625) continue;
            // Project this colour onto the local foreground/background line.
            // Keep the model mask where the two colours cannot explain it.
            const r = data[i] - br / bn, g = data[i + 1] - bg / bn, b = data[i + 2] - bb / bn;
            const a = Math.max(0, Math.min(1, (r * dr + g * dg + b * db) / contrast));
            const residual = (r - a * dr) ** 2 + (g - a * dg) ** 2 + (b - a * db) ** 2;
            const confidence = contrast / (contrast + 900 + residual * 6) * (1 - (distance[p] / (radius * 3)) ** 2);
            // Outside the predicted edge, small fluctuations in the sampled
            // background are not enough evidence to extend the silhouette.
            if (mask[p] < 12 && a < 0.1) continue;
            mask[p] += confidence * (255 * a - mask[p]);
            // Unmix the local background. At very low opacity lean towards
            // the nearby solid foreground rather than amplifying colour noise.
            const mix = 1 - mask[p] / 255;
            const spill = confidence * (1 - a) * (1 - mix);
            data[i] += dr * spill + mix * (fr / fn - data[i]);
            data[i + 1] += dg * spill + mix * (fg / fn - data[i + 1]);
            data[i + 2] += db * spill + mix * (fb / fn - data[i + 2]);
        }
    }
}
