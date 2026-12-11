type PixelSize = { width: number; height: number };
type RGB = [number, number, number];

export type DualBackgroundOptions = {
    hazeThreshold?: number;
    correctBackground?: boolean;
};

export function validateDualBackgroundSize(black: PixelSize, white: PixelSize) {
    if (black.width !== white.width || black.height !== white.height) throw new Error("两张图片的像素尺寸必须相同。");
    if (!Number.isInteger(black.width) || !Number.isInteger(black.height) || black.width < 1 || black.height < 1
        || black.width > 8192 || black.height > 8192 || black.width * black.height > 4096 ** 2) {
        throw new Error("图片宽高须在 1–8192 像素内，面积最多 1677 万像素。");
    }
}

function estimateBorderColor(pixels: Uint8ClampedArray, { width, height }: PixelSize): RGB {
    const histogram = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
    const margin = Math.max(1, Math.round(Math.min(width, height) * 0.02));
    let samples = 0;
    const sample = (x: number, y: number) => {
        const pixel = (y * width + x) * 4;
        histogram[0][pixels[pixel]] += 1;
        histogram[1][pixels[pixel + 1]] += 1;
        histogram[2][pixels[pixel + 2]] += 1;
        samples += 1;
    };
    for (let y = 0; y < height; y += 1) {
        const all = y < margin || y >= height - margin;
        for (let x = 0; x < (all ? width : margin); x += 1) sample(x, y);
        if (!all) for (let x = Math.max(margin, width - margin); x < width; x += 1) sample(x, y);
    }
    const median = (channel: number) => {
        let count = 0;
        for (let value = 0; value < 256; value += 1) {
            count += histogram[channel][value];
            if (count > samples / 2) return value;
        }
        return 0;
    };
    return [median(0), median(1), median(2)];
}

/** Replace the opaque black composite buffer with recovered straight RGBA. */
export function reconstructDualBackground(black: Uint8ClampedArray, white: Uint8ClampedArray, size?: PixelSize, options: DualBackgroundOptions = {}) {
    if (!black.length || black.length !== white.length || black.length % 4 !== 0) throw new Error("黑底与白底像素数据不匹配。");
    if (size && black.length !== size.width * size.height * 4) throw new Error("双图像素数据与尺寸不匹配。");
    const blackBackdrop = size ? estimateBorderColor(black, size) : [0, 0, 0];
    const whiteBackdrop = size ? estimateBorderColor(white, size) : [255, 255, 255];
    const backdropDifference = whiteBackdrop.map((value, channel) => value - blackBackdrop[channel]);
    if (backdropDifference.reduce((sum, value) => sum + value, 0) < -96) throw new Error("黑白底图可能放反了。交换两张图后重试。");
    const calibrate = Boolean(size && options.correctBackground);
    const span = calibrate ? backdropDifference : [255, 255, 255];
    const norm = span[0] ** 2 + span[1] ** 2 + span[2] ** 2;
    if (calibrate && norm < 3 * 48 ** 2) throw new Error("两张图的边缘底色太接近，请关闭偏灰底色校正，或换用底色差异更明显的图片。");
    const hazeThreshold = options.hazeThreshold ?? 0;
    for (let i = 0; i < black.length; i += 4) {
        if (black[i + 3] !== 255 || white[i + 3] !== 255) throw new Error("黑底与白底素材必须是不透明图片。");
        // White minus black leaves background only. Project its RGB difference onto the measured backdrop span.
        const projection = (white[i] - black[i]) * span[0] + (white[i + 1] - black[i + 1]) * span[1] + (white[i + 2] - black[i + 2]) * span[2];
        const alpha = Math.max(0, Math.min(255, Math.round((1 - projection / norm) * 255)));
        const visible = alpha > hazeThreshold;
        const unblend = visible ? 255 / alpha : 0;
        const backgroundPart = calibrate ? 1 - alpha / 255 : 0;
        black[i] = (black[i] - backgroundPart * blackBackdrop[0]) * unblend;
        black[i + 1] = (black[i + 1] - backgroundPart * blackBackdrop[1]) * unblend;
        black[i + 2] = (black[i + 2] - backgroundPart * blackBackdrop[2]) * unblend;
        black[i + 3] = visible ? alpha : 0;
    }
}
