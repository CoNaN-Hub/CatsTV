import { expect, test } from "bun:test";
import { addRepairTarget, cleanLayerAlpha, featherRepair, keyBackdrop } from "../src/pages/tools/atelier-native/layer-matting";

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
