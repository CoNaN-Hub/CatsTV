// Points are normalized to the original image, so preview and export use the same brush.
export type ImagePoint = { x: number; y: number };
export type PointDrag = { from: ImagePoint; to: ImagePoint; radius: number };

export function warpPixels(data: Uint8ClampedArray, width: number, height: number, drag: PointDrag) {
    const dx = (drag.to.x - drag.from.x) * width;
    const dy = (drag.to.y - drag.from.y) * height;
    const distance = Math.hypot(dx, dy);
    if (!distance) return;
    const x0 = drag.to.x * width,
        y0 = drag.to.y * height;
    // A drag must move the picked point all the way to its destination without
    // folding the mesh. The smoothstep slope peaks at 1.5 / radius.
    const radius = Math.max((Math.min(width, height) * drag.radius) / 100, distance * 1.55);
    const left = Math.max(0, Math.floor(x0 - radius)),
        right = Math.min(width, Math.ceil(x0 + radius));
    const top = Math.max(0, Math.floor(y0 - radius)),
        bottom = Math.min(height, Math.ceil(y0 + radius));
    const original = data.slice();
    for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
            const t = Math.sqrt((x - x0) ** 2 + (y - y0) ** 2) / radius;
            if (t >= 1) continue;
            const weight = (1 - t) ** 2 * (1 + 2 * t);
            const sx = Math.max(0, Math.min(width - 1, x - dx * weight));
            const sy = Math.max(0, Math.min(height - 1, y - dy * weight));
            const u = Math.floor(sx),
                v = Math.floor(sy),
                fx = sx - u,
                fy = sy - v;
            const a = (v * width + u) * 4,
                b = u + 1 < width ? a + 4 : a;
            const step = v + 1 < height ? width * 4 : 0;
            for (let k = 0; k < 4; k++) {
                const hi = original[a + k] * (1 - fx) + original[b + k] * fx;
                const lo = original[a + step + k] * (1 - fx) + original[b + step + k] * fx;
                data[(y * width + x) * 4 + k] = hi * (1 - fy) + lo * fy;
            }
        }
    }
}
