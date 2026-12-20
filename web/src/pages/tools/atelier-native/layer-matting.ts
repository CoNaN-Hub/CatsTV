// Two passes in thirds of a pixel. Background repair needs a wider band on
// large images than the small neighbourhood used for speck removal.
export function distanceFromCore(distance: Uint8Array | Uint16Array, width: number) {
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

export function keyBackdrop(data: Uint8ClampedArray, backdrop: "alpha" | "green" | "magenta", pureGreen = false) {
    let transparent = false;
    for (let offset = 0; offset < data.length; offset += 4) {
        const red = data[offset],
            green = data[offset + 1],
            blue = data[offset + 2];
        const chroma = backdrop === "green" ? green - Math.max(red, blue) : Math.min(red, blue) - green;
        if (backdrop === "green" && pureGreen && chroma > 24) {
            // Subpixel lines on a verified bright screen can carry much more
            // green than foreground. Recover coverage before resizing, leave
            // compression noise near pure green out, and unmix the edge RGB.
            const coverage = Math.max(0, (236 - chroma) / 212);
            data[offset + 3] *= coverage;
            if (data[offset + 3]) {
                // Chroma subsampling on green can tint a neutral hair or wire.
                // Limit correction to weak colour differences in the transition.
                const neutral = (red + blue) / 2;
                const fade = Math.min(1, (chroma - 24) / 50, Math.max(0, (65 - Math.abs(red - blue)) / 35));
                data[offset] = (red + fade * (neutral - red)) / coverage;
                data[offset + 1] = neutral / coverage;
                data[offset + 2] = (blue + fade * (neutral - blue)) / coverage;
            }
        } else if (backdrop !== "alpha" && chroma > 36) {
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

// Fill gaps bracketed by the same object in both axes (e.g. spokes inside
// a wheel). Build each envelope separately before merging the repair areas.
export function addRepairTarget(core: Uint16Array, stride: number, mask: ImageData, left = 0, top = 0) {
    const { width, height, data } = mask;
    const first = new Int32Array(width).fill(height);
    const last = new Int32Array(width).fill(-1);
    const start = new Int32Array(height).fill(width);
    const end = new Int32Array(height).fill(-1);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (data[(y * width + x) * 4 + 3] < 16) continue;
            if (y < first[x]) first[x] = y;
            last[x] = y;
            if (x < start[y]) start[y] = x;
            end[y] = x;
        }
    }
    for (let y = 0; y < height; y++) {
        const row = (y + top) * stride + left;
        for (let x = start[y]; x <= end[y]; x++) {
            if (first[x] <= y && y <= last[x]) core[row + x] = 1;
        }
    }
}

export function featherRepair(mask: ImageData | Uint16Array, patch: ImageData) {
    const { width, height } = patch;
    const distance = mask instanceof Uint16Array ? mask : new Uint16Array(width * height);
    if (!(mask instanceof Uint16Array)) {
        if (mask.width !== width || mask.height !== height) throw Error("修复蒙版与背景尺寸不一致。");
        addRepairTarget(distance, width, mask);
    }
    for (let p = 0; p < distance.length; p++) distance[p] = distance[p] ? 0 : 65535;
    distanceFromCore(distance, width);
    const short = Math.min(width, height);
    const grow = Math.max(1, Math.round(short * 0.02));
    const feather = Math.max(3, Math.round(short * 0.025));
    for (let p = 0; p < distance.length; p++) {
        const d = distance[p] / 3 - grow;
        if (d <= 0) continue;
        const t = Math.min(1, d / feather);
        patch.data[p * 4 + 3] *= 1 - t * t * (3 - 2 * t);
    }
}
