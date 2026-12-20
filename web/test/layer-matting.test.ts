import { expect, test } from "bun:test";
import { addRepairTarget, cleanLayerAlpha, featherRepair, keyBackdrop } from "../src/pages/tools/atelier-native/layer-matting";
import { guideMaskEdges, reduceLayer } from "../src/pages/tools/atelier-native/layer-detail";

function plane(width = 64, height = 48, alpha = 0) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 3; i < data.length; i += 4) data[i] = alpha;
    const index = (x: number, y: number) => (y * width + x) * 4 + 3;
    return {
        image: { width, height, data } as ImageData,
        get: (x: number, y: number) => data[index(x, y)],
        set(x: number, y: number, value = 255) {
            data[index(x, y)] = value;
        },
    };
}

test("补绘覆盖整个轮圈及细辐条，保留轮廓外未涉及的原图", () => {
    const mask = plane(),
        patch = plane(64, 48, 255);
    for (let y = 8; y < 40; y++) {
        for (let x = 16; x < 48; x++) {
            const radius = Math.hypot(x - 32, y - 24);
            if (radius >= 12 && radius <= 14) mask.set(x, y);
        }
    }
    featherRepair(mask.image, patch.image);
    expect(patch.get(46, 24)).toBe(255);
    expect(patch.get(47, 24)).toBe(255);
    expect(patch.get(48, 24)).toBeGreaterThan(patch.get(49, 24));
    expect(patch.get(49, 24)).toBeGreaterThan(0);
    expect(patch.get(50, 24)).toBe(0);
    expect(patch.get(32, 24)).toBe(255);
    expect(patch.get(17, 9)).toBe(0);
    expect(patch.get(0, 0)).toBe(0);
});

test("独立目标只填各自内部孔隙，错开的远端轮廓不会跨目标连成一片", () => {
    const core = new Uint16Array(200 * 200);
    const patch = plane(200, 200, 255);
    const first = plane(70, 70),
        second = plane(70, 70);
    for (let i = 0; i < 70; i++) {
        first.set(0, i);
        first.set(i, 0);
        second.set(69, i);
        second.set(i, 69);
    }
    addRepairTarget(core, 200, first.image, 50, 50);
    addRepairTarget(core, 200, second.image, 80, 80);
    featherRepair(core, patch.image);
    expect(patch.get(100, 100)).toBe(0);
    expect(patch.get(54, 90)).toBe(255);
    expect(patch.get(56, 90)).toBeGreaterThan(patch.get(58, 90));
    expect(patch.get(59, 90)).toBe(0);
    expect(patch.get(149, 100)).toBe(255);
});

test("仅补背景的框选兜底也能外扩羽化，叠加多个目标不会重复加深边缘", () => {
    const mask = plane(),
        patch = plane(64, 48, 164);
    for (let y = 5; y <= 22; y++) {
        for (let x = 0; x <= 20; x++) mask.set(x, y);
    }
    mask.set(32, 13);
    featherRepair(mask.image, patch.image);
    expect(patch.get(0, 5)).toBe(164);
    expect(patch.get(20, 13)).toBe(164);
    expect(patch.get(22, 13)).toBeGreaterThan(0);
    expect(patch.get(22, 13)).toBeLessThan(164);
    expect(patch.get(27, 13)).toBe(0);
    expect(patch.get(32, 13)).toBe(164);
    expect(patch.get(63, 12)).toBe(0);
});

test("移除孤立杂点和低透明底噪，保留单像素斜向轮辐与抗锯齿透明度", () => {
    const p = plane(64, 48, 3);
    for (let i = 0; i < 21; i++) p.set(10 + i, 5 + i, 117);
    p.set(11, 5, 9);
    p.set(4, 31, 255);
    p.set(45, 4, 65);
    p.set(46, 4, 65);
    p.set(45, 5, 65);
    p.set(46, 5, 65);
    cleanLayerAlpha(p.image);
    expect(p.get(0, 0)).toBe(0);
    expect(p.get(4, 31)).toBe(0);
    expect(p.get(46, 4)).toBe(0);
    expect(p.get(11, 5)).toBe(9);
    for (let i = 0; i < 21; i++) expect(p.get(10 + i, 5 + i)).toBe(117);
    const icon = plane(8, 8);
    icon.set(7, 0);
    cleanLayerAlpha(icon.image);
    expect(icon.get(7, 0)).toBe(255);
});

test("仅对绿幕半透明过渡去绿，不改实色或原生透明通道", () => {
    const data = new Uint8ClampedArray([0, 255, 0, 255, 50, 117, 40, 255, 80, 100, 70, 255]);
    const native = data.slice();
    expect(keyBackdrop(data, "green")).toBe(true);
    expect(data[3]).toBe(0);
    expect(Array.from(data.slice(4, 8))).toEqual([50, 50, 40, 128]);
    expect(data.slice(8)).toEqual(native.slice(8));
    const original = native.slice();
    expect(keyBackdrop(native, "alpha")).toBe(false);
    expect(native).toEqual(original);
});

test("先去绿再按覆盖面积缩小，亚像素斜线在不同采样位置保持连续，镂空处透明", () => {
    const input = plane(84, 84, 255).image;
    const output = plane(28, 28);
    // A one-pixel line with subsampled green spill. At this scale, a
    // centre-only sampler would drop two rows in every three.
    for (let y = 0; y < input.height; y++) {
        for (let x = 0; x < input.width; x++) {
            const wire = x === 16 + Math.floor(y / 3);
            input.data.set(wire ? [85, 170, 55, 255] : [2, 252, 0, 255], 4 * (x + y * input.width));
        }
    }
    expect(keyBackdrop(input.data, "green", true)).toBe(true);
    reduceLayer(input, output.image);
    cleanLayerAlpha(output.image);
    for (let y = 0; y < 28; y++) {
        const x = Math.floor((16 + y) / 3);
        expect(output.get(x, y)).toBeGreaterThan(50);
        expect(output.get(x, y)).toBeLessThan(70);
        expect(output.get(x - 1, y)).toBe(0);
        expect(output.get(x + 1, y)).toBe(0);
        const rgb = output.image.data.slice(4 * (28 * y + x), 4 * (28 * y + x) + 3);
        expect(Math.max(...rgb) - Math.min(...rgb)).toBeLessThan(5);
    }
});

test("非整数缩小保留细线面积及颜色，避免把透明区域的色彩带入前景", () => {
    const input = plane(7, 3).image, output = plane(2, 1);
    for (let p = 0; p < 21; p++) input.data.set(p % 7 === 3 ? [26, 36, 68, 255] : [0, 255, 0, 0], 4 * p);
    reduceLayer(input, output.image);
    expect(Array.from(output.image.data)).toEqual([26, 36, 68, 36, 26, 36, 68, 36]);
});

test("非整数比例分段缩图，跨段边缘与整幅处理逐像素一致", () => {
    const input = plane(46, 73).image;
    for (let i = 0; i < input.data.length; i++) input.data[i] = (i * 47) % 256;
    const full = plane(13, 21).image, output = plane(13, 21).image;
    reduceLayer(input, full);
    const scale = input.height / output.height;
    for (let start = 0; start < output.height; start += 5) {
        const end = Math.min(output.height, start + 5);
        const top = Math.floor(start * scale), bottom = Math.ceil(end * scale);
        const strip = plane(input.width, bottom - top).image;
        strip.data.set(input.data.subarray(top * 4 * input.width, bottom * 4 * input.width));
        reduceLayer(strip, output, { fullHeight: input.height, start, end });
    }
    expect(output.data).toEqual(full.data);
});

function fur() {
    const source = plane(40, 24, 255).image;
    const mask = new Uint8ClampedArray(source.width * source.height);
    for (let p = 0; p < mask.length; p++) {
        const foreground = p % source.width < 20;
        mask[p] = foreground ? 255 : 0;
        source.data.set(foreground ? [20, 20, 20, 255] : [220, 160, 40, 255], p * 4);
    }
    const index = (x: number, y: number) => x + source.width * y;
    // Half-covered dark fur on both sides of a binary silhouette.
    for (const x of [19, 20, 21]) source.data.set([120, 90, 30, 255], index(x, 12) * 4);
    return { source, mask, index };
}

test("按原图还原毛发透明过渡并去掉底色，保留实边和主体细节", () => {
    const { source, mask, index } = fur();
    guideMaskEdges(source, mask, { x: 0, y: 0, width: 40, height: 24 });
    for (const x of [19, 20, 21]) {
        const p = index(x, 12);
        expect(mask[p]).toBeGreaterThan(85);
        expect(mask[p]).toBeLessThan(145);
        expect(source.data[p * 4]).toBeLessThan(45);
        expect(source.data[p * 4 + 1]).toBeLessThan(45);
    }
    expect(mask[index(19, 1)]).toBe(255);
    expect(mask[index(20, 1)]).toBe(0);
    expect(mask[index(12, 12)]).toBe(255);
});

test("不越过抠补框或扩散到透明源图像素，同色背景保留模型的判断", () => {
    const { source, mask, index } = fur();
    source.data[index(20, 12) * 4 + 3] = 0;
    guideMaskEdges(source, mask, { x: 0, y: 0, width: 21, height: 24 });
    expect(mask[index(20, 12)]).toBe(0);
    expect(mask[index(21, 12)]).toBe(0);
    const flat = plane(40, 24, 255).image;
    const previous = mask.slice();
    guideMaskEdges(flat, mask, { x: 0, y: 0, width: 40, height: 24 });
    expect(mask).toEqual(previous);
});
