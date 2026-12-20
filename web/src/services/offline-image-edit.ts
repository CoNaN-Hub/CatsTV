import type { ImageEdit } from "@/lib/canvas/image-edit";

// Only remove pixels connected to a matching corner. Preserve interior highlights.
export function edgeMask(data: Uint8ClampedArray, width: number, height: number) {
    const size = width * height;
    const mask = new Uint8Array(size);
    const queue = new Uint32Array(size);
    let total = 0;
    for (const corner of [0, width - 1, size - width, size - 1]) {
        if (mask[corner]) continue;
        const c = corner * 4;
        let end = 0;
        const visit = (p: number) => {
            if (mask[p]) return;
            const i = 4 * p;
            if (data[i + 3] && Math.max(Math.abs(data[i] - data[c]), Math.abs(data[i + 1] - data[c + 1]), Math.abs(data[i + 2] - data[c + 2]), Math.abs(data[i + 3] - data[c + 3])) > 32) return;
            mask[p] = 1;
            queue[end++] = p;
        };
        visit(corner);
        for (let j = 0; j < end; j++) {
            const p = queue[j];
            if (p % width) visit(p - 1);
            if (p % width < width - 1) visit(p + 1);
            if (p >= width) visit(p - width);
            if (p < size - width) visit(p + width);
        }
        total += end;
    }
    if (total < size * 0.01 || total === size) throw Error("无法区分主体和背景，请改用智能模型或更换图片");
    return mask;
}

export async function offlineEdit(source: Blob, edit: ImageEdit, signal: AbortSignal) {
    const image = await createImageBitmap(source);
    const canvas = document.createElement("canvas");
    try {
        signal.throwIfAborted();
        const { width: w, height: h } = image;
        const mirror = edit.engine === "mirror";
        const scale = edit.engine === "resize2x" ? 2 : 1;
        const W = mirror ? edit.width : w * scale,
            H = mirror ? edit.height : h * scale;
        if (W * H > 16777216 || W > 16384 || H > 16384) throw Error("本地编辑输出过大，请缩小尺寸后再试");
        canvas.width = W;
        canvas.height = H;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw Error("无法创建画布");
        const save = async (label: string) => {
            signal.throwIfAborted();
            const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(Error("无法导出图片"))), "image/png"));
            signal.throwIfAborted();
            return { blob, label };
        };
        if (mirror) {
            for (let y = Math.floor(-edit.top / h); y * h + edit.top < H; y++) {
                for (let x = Math.floor(-edit.left / w); x * w + edit.left < W; x++) {
                    const flipX = Math.abs(x % 2);
                    const flipY = Math.abs(y % 2);
                    ctx.setTransform(flipX ? -1 : 1, 0, 0, flipY ? -1 : 1, edit.left + (x + flipX) * w, edit.top + (y + flipY) * h);
                    ctx.drawImage(image, 0, 0);
                }
            }
            return [await save("镜像扩图")];
        }
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(image, 0, 0, W, H);
        if (scale === 2) return [await save("本地放大 2×")];
        const pixels = ctx.getImageData(0, 0, w, h);
        const mask = edgeMask(pixels.data, w, h);
        const outputs = [];
        if (edit.action === "layers") {
            const background = ctx.getImageData(0, 0, w, h);
            for (let i = 0; i < mask.length; i++) if (!mask[i]) background.data[i * 4 + 3] = 0;
            ctx.putImageData(background, 0, 0);
            outputs.push(await save("背景（主体区域透明）"));
        }
        for (let i = 0; i < mask.length; i++) if (mask[i]) pixels.data[i * 4 + 3] = 0;
        ctx.putImageData(pixels, 0, 0);
        outputs.push(await save("纯色背景抠图"));
        return outputs;
    } finally {
        image.close();
        canvas.width = 0;
    }
}
