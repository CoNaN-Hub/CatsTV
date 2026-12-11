import { expect, test } from "bun:test";

import { reconstructDualBackground, validateDualBackgroundSize } from "../src/pages/tools/tool-dual-background-pixels";

test("black and white composites recover opaque detail, soft edges and transparent pixels", () => {
    const black = new Uint8ClampedArray([
        16, 32, 48, 255,
        70, 110, 200, 255,
        0, 0, 0, 255,
    ]);
    const white = new Uint8ClampedArray([
        220, 236, 252, 255,
        70, 110, 200, 255,
        255, 255, 255, 255,
    ]);
    reconstructDualBackground(black, white);
    expect(Array.from(black)).toEqual([80, 160, 240, 51, 70, 110, 200, 255, 0, 0, 0, 0]);
});

test("encoded channel rounding is averaged and reconstructed colors stay representable", () => {
    const black = new Uint8ClampedArray([2, 1, 2, 255]);
    const white = new Uint8ClampedArray([255, 255, 255, 255]);
    reconstructDualBackground(black, white);
    expect(Array.from(black)).toEqual([255, 128, 255, 2]);
});

test("rejects mismatched sizes, oversized canvases and already transparent composites", () => {
    expect(() => validateDualBackgroundSize({ width: 32, height: 64 }, { width: 64, height: 32 })).toThrow("尺寸必须相同");
    expect(() => validateDualBackgroundSize({ width: 8192, height: 8192 }, { width: 8192, height: 8192 })).toThrow("像素");
    expect(() => reconstructDualBackground(new Uint8ClampedArray([0, 0, 0, 255]), new Uint8ClampedArray([255, 255, 255, 128])))
        .toThrow("必须是不透明图片");
});

test("edge calibration recovers alpha from gray composite backgrounds", () => {
    const black = new Uint8ClampedArray(9 * 4);
    const white = new Uint8ClampedArray(9 * 4);
    for (let pixel = 0; pixel < 9; pixel += 1) {
        black.set([28, 28, 28, 255], pixel * 4);
        white.set([228, 228, 228, 255], pixel * 4);
    }
    black.set([44, 74, 104, 255], 16);
    white.set([144, 174, 204, 255], 16);
    reconstructDualBackground(black, white, { width: 3, height: 3 }, { correctBackground: true });
    expect(Array.from(black.slice(0, 4))).toEqual([0, 0, 0, 0]);
    expect(Array.from(black.slice(16, 20))).toEqual([60, 120, 179, 128]);
});

test("low-alpha cleanup clears haze without weakening a stronger edge", () => {
    const black = new Uint8ClampedArray([7, 6, 5, 255, 21, 42, 63, 255]);
    const white = new Uint8ClampedArray([252, 251, 250, 255, 206, 227, 248, 255]);
    reconstructDualBackground(black, white, { width: 2, height: 1 }, { hazeThreshold: 12 });
    expect(Array.from(black)).toEqual([0, 0, 0, 0, 76, 153, 230, 70]);
});

test("sized processing detects reversed backgrounds and impossible gray calibration", () => {
    const white = new Uint8ClampedArray([232, 232, 232, 255]);
    const black = new Uint8ClampedArray([16, 16, 16, 255]);
    expect(() => reconstructDualBackground(white, black, { width: 1, height: 1 })).toThrow("交换");
    expect(() => reconstructDualBackground(black, black.slice(), { width: 1, height: 1 }, { correctBackground: true })).toThrow("底色太接近");
});
