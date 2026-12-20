import { expect, test } from "bun:test";
import { edgeMask } from "../src/services/offline-image-edit";

test("纯色背景只消除边缘连通区域，保留主体内的白色", () => {
    const pixels = new Uint8ClampedArray(5 * 5 * 4).fill(255);
    for (const i of [6,7,8,11,13,16,17,18]) pixels[i * 4] = 0;
    const mask = edgeMask(pixels,5,5);
    expect(mask[12]).toBe(0);
    expect(mask[6]).toBe(0);
    expect(mask.reduce((a,b)=>a+b,0)).toBe(16);
});

test("纯色图不输出全透明结果", () => {
    expect(() => edgeMask(new Uint8ClampedArray(64).fill(255),4,4)).toThrow("无法区分");
});
