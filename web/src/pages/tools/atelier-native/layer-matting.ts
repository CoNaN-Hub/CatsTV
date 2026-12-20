// Two passes in thirds of a pixel. All consumers have a short, bounded radius,
// so a byte per pixel is sufficient even for a full-size 8K document.
function distanceFromCore(distance: Uint8Array, width: number) {
    for (let p = 0; p < distance.length; p++) {
        if (!distance[p]) continue;
        const x = p % width;
        let d = distance[p];
        if (x) d = Math.min(d, distance[p - 1] + 3);
        if (p >= width) {
            d = Math.min(d, distance[p - width] + 3);
            if (x) d = Math.min(d, distance[p - width - 1] + 4);
            if (x + 1 < width) d = Math.min(d, distance[p - width + 1] + 4);
        }
        distance[p] = d;
    }
    for (let p = distance.length - 1; p >= 0; p--) {
        if (!distance[p]) continue;
        const x = p % width;
        let d = distance[p];
        if (x + 1 < width) d = Math.min(d, distance[p + 1] + 3);
        if (p + width < distance.length) {
            d = Math.min(d, distance[p + width] + 3);
            if (x) d = Math.min(d, distance[p + width - 1] + 4);
            if (x + 1 < width) d = Math.min(d, distance[p + width + 1] + 4);
        }
        distance[p] = d;
    }
}

// Ignore isolated compression noise before computing a crop. Search only until
// an island is known to be substantial. Diagonally connected hairs, spokes and
// faint antialiased pixels near a retained contour keep their original alpha.
export function cleanLayerAlpha({ width, height, data }: ImageData) {
    const count = width * height;
    const state = new Uint8Array(count);
    let peak = 0;
    for (let i = 3; i < data.length; i += 4) peak = Math.max(peak, data[i]);
    if (!peak) return;
    const threshold = Math.max(1, Math.min(24, Math.round(peak / 4)));
    const speck = Math.max(count < 1024 ? 2 : 4, Math.min(12, Math.round(count / 150000)));
    const queue = new Uint32Array(speck + 1);
    for (let p = 0; p < count; p++) state[p] = data[p * 4 + 3] >= threshold ? 1 : 255;
    let retained = false;
    for (let p = 0; p < count; p++) {
        if (state[p] !== 1) continue;
        if ((p % width && state[p - 1] === 0) || (p >= width && state[p - width] === 0)) {
            state[p] = 0;
            continue;
        }
        let length = 1,
            keep = false;
        queue[0] = p;
        state[p] = 255;
        search: for (let i = 0; i < length; i++) {
            const point = queue[i],
                x = point % width;
            for (let row = point - width; row <= point + width; row += width) {
                if (row < 0 || row >= count) continue;
                const right = row + Number(x < width - 1);
                for (let q = row - Number(x > 0); q <= right; q++) {
                    if (state[q] === 0) {
                        keep = true;
                        break search;
                    }
                    if (state[q] !== 1) continue;
                    queue[length++] = q;
                    state[q] = 255;
                    if (length > speck || Math.abs((q % width) - (p % width)) >= 3 || q - p >= width * 3) {
                        keep = true;
                        break search;
                    }
                }
            }
        }
        if (keep) {
            retained = true;
            for (let i = 0; i < length; i++) state[queue[i]] = 0;
        }
    }
    // A tiny standalone graphic may itself be only one or two pixels.
    if (!retained) return;
    distanceFromCore(state, width);
    const margin = Math.max(2, Math.min(6, Math.round(Math.min(width, height) / 500)));
    for (let p = 0; p < count; p++) {
        if (state[p] > margin * 3) data[p * 4 + 3] = 0;
    }
}

export function keyBackdrop(data: Uint8ClampedArray, backdrop: "alpha" | "green" | "magenta") {
    let transparent = false;
    for (let offset = 0; offset < data.length; offset += 4) {
        const red = data[offset],
            green = data[offset + 1],
            blue = data[offset + 2];
        const chroma = backdrop === "green" ? green - Math.max(red, blue) : Math.min(red, blue) - green;
        if (backdrop !== "alpha" && chroma > 36) {
            data[offset + 3] *= 1 - Math.min(1, (chroma - 36) / 62);
            // Remove green spill only in the keyed transition, without
            // reducing the opacity of fine lines any further.
            if (backdrop === "green" && data[offset + 3] > 0 && data[offset + 3] < 255) {
                data[offset + 1] = Math.max(red, blue);
            }
        }
        if (data[offset + 3] < 250) transparent = true;
    }
    return transparent;
}

// The model sees the full reference and may redraw areas outside the object.
// Use full replacement through the contour and its immediate rim, then taper
// the generated opacity to zero so untouched source pixels stay exact.
export function featherRepair(mask: ImageData, patch: ImageData) {
    const { width, height } = mask;
    if (patch.width !== width || patch.height !== height) throw Error("修复蒙版与背景尺寸不一致。");
    const distance = new Uint8Array(width * height);
    for (let p = 0; p < distance.length; p++) distance[p] = mask.data[p * 4 + 3] >= 16 ? 0 : 255;
    distanceFromCore(distance, width);
    const short = Math.min(width, height);
    const grow = Math.max(1, Math.min(8, Math.round(short / 300)));
    const feather = Math.max(3, Math.min(32, Math.round(short / 80)));
    for (let p = 0; p < distance.length; p++) {
        const d = distance[p] / 3 - grow;
        if (d <= 0) continue;
        const t = Math.min(1, d / feather);
        patch.data[p * 4 + 3] *= 1 - t * t * (3 - 2 * t);
    }
}
