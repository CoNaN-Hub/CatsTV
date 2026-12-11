import { expect, test } from "bun:test";

import {
    enhanceTexturePixels,
    resolveTextureSettings,
    textureAdjustments,
    validateTextureDimensions,
} from "@/pages/tools/tool-texture-enhance-render";

test("zero-strength neutral texture processing preserves every original channel", () => {
    const raw = [25, 120, 230, 255, 211, 19, 160, 67, 9, 31, 72, 0];
    const pixels = new Uint8ClampedArray(raw);
    enhanceTexturePixels(pixels, 3, 1, resolveTextureSettings("cinematic", 0, textureAdjustments));
    expect([...pixels]).toEqual(raw);
});

test("detail enhancement increases local contrast without changing transparency", () => {
    const pixels = new Uint8ClampedArray([90, 90, 90, 255, 155, 155, 155, 153]);
    enhanceTexturePixels(pixels, 2, 1, resolveTextureSettings("balanced", 0, { ...textureAdjustments, detail: 70 }));
    expect(pixels[0]).toBeLessThan(90);
    expect(pixels[4]).toBeGreaterThan(155);
    expect([pixels[3], pixels[7]]).toEqual([255, 153]);

    const clearNeighbor = new Uint8ClampedArray([95, 95, 95, 180, 255, 255, 255, 0]);
    enhanceTexturePixels(clearNeighbor, 2, 1, resolveTextureSettings("balanced", 0, { ...textureAdjustments, detail: 70 }));
    expect([...clearNeighbor]).toEqual([95, 95, 95, 180, 255, 255, 255, 0]);
});

test("plain areas remain even, and over-sized original PNGs are rejected rather than downscaled", () => {
    const pixels = new Uint8ClampedArray([60, 81, 209, 255, 60, 81, 209, 255, 60, 81, 209, 255]);
    enhanceTexturePixels(pixels, 1, 3, resolveTextureSettings("natural", 50, textureAdjustments));
    expect([...pixels.slice(0, 4)]).toEqual([...pixels.slice(4, 8)]);
    expect([...pixels.slice(0, 4)]).toEqual([...pixels.slice(8, 12)]);
    expect(() => validateTextureDimensions(3840, 2160)).not.toThrow();
    expect(() => validateTextureDimensions(9000, 5000)).toThrow("原尺寸");
});
