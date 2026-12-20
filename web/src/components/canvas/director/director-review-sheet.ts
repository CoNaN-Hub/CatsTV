import type { DirectorReviewFrame } from "@/lib/canvas/director/director-visual-review";

/** Each camera takes one reference slot. Preserve the full frames for scrubbing in the report. */
export async function directorReviewSheet(frame: DirectorReviewFrame, signal: AbortSignal) {
    const meter = document.createElement("canvas");
    meter.width = 192;
    meter.height = 108;
    const probe = meter.getContext("2d", { willReadFrequently: true });
    let peak = 0;
    let peakTime = 0;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法初始化运镜检查画布");
    let width = 0;
    let height = 0;
    let columns = 0;
    const label = 28;
    for (const [i, file] of frame.images.entries()) {
        signal.throwIfAborted();
        const image = await createImageBitmap(file);
        try {
            // Bright practical lamps are intentional. Report a measurement, not a verdict.
            if (probe) {
                probe.drawImage(image, 0, 0, meter.width, meter.height);
                const { data } = probe.getImageData(0, 0, meter.width, meter.height);
                let hot = 0;
                for (let j = 0; j < data.length; j += 4) {
                    const r = data[j], g = data[j + 1], b = data[j + 2];
                    if (data[j + 3] > 240 && Math.max(r, g, b) >= 253 && r * 0.213 + g * 0.715 + b * 0.072 >= 238) hot++;
                }
                if (hot > peak) {
                    peak = hot;
                    peakTime = frame.motion.times[i];
                }
            }
            if (frame.images.length === 1) break;
            if (!i) {
                const ratio = Math.min(1, 560 / Math.max(image.width, image.height));
                width = Math.max(1, Math.round(image.width * ratio));
                height = Math.max(1, Math.round(image.height * ratio));
                columns = Math.min(frame.images.length, width > height ? 2 : 3);
                canvas.width = columns * width;
                canvas.height = (height + label) * Math.ceil(frame.images.length / columns);
                ctx.fillStyle = "#16181b";
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                ctx.font = "bold 18px sans-serif";
                ctx.fillStyle = "white";
                ctx.imageSmoothingQuality = "high";
            }
            const x = (i % columns) * width;
            const y = Math.floor(i / columns) * (height + label);
            ctx.fillText(frame.motion.times[i].toFixed(2) + " s", x + 8, y + 20);
            ctx.drawImage(image, x, y + label, width, height);
        } finally {
            image.close();
        }
    }
    signal.throwIfAborted();
    const percent = 100 * peak / (meter.width * meter.height);
    const highlight = percent >= 0.5 ? `机位${frame.index}在${peakTime.toFixed(2)}秒有${percent.toFixed(1)}%高亮` : "";
    if (frame.images.length === 1) return { file: frame.file, highlight };
    const file = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
        file => file ? resolve(file) : reject(new Error("无法合成多帧审片图")), "image/png",
    ));
    return { file, highlight };
}
