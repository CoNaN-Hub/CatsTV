import { expect, test } from "bun:test";
import { warpPixels } from "../src/lib/canvas/canvas-point-warp";

test("moves a picked feature to the destination at both preview and export scale and leaves the surroundings untouched", () => {
    for (const scale of [1, 2]) {
        const width = 40 * scale,
            height = 20 * scale;
        const image = new Uint8ClampedArray(width * height * 4);
        const pixel = (x: number, y: number) => (x * scale + y * scale * width) * 4;
        image[pixel(10, 10)] = 255;
        image[pixel(36, 10)] = 100;
        warpPixels(image, width, height, { from: { x: 0.25, y: 0.5 }, to: { x: 0.4, y: 0.5 }, radius: 25 });
        expect(image[pixel(16, 10)]).toBe(255);
        expect(image[pixel(36, 10)]).toBe(100);
        expect(image[pixel(10, 10)]).toBe(0);
    }
});
