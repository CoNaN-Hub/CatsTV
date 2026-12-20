import type { EditRoute, ImageEdit } from "@/lib/canvas/image-edit";
import type { AtelierModel } from "./bridge";

type Action = ImageEdit["action"];

function priority(model: AtelierModel, action: Action) {
    if (model.previewOnly) return -1;
    const masked = action === "expand" || action === "mask";
    const native = (masked && model.supportsMask) || (action === "animate" && model.loopFrames);
    return (native ? 100 : 0) + (model.priority ?? (model.highestQuality ? 4 : 2)) * 10 +
        Number(!!model.highestQuality) * 3 + Number(model.preferred);
}

// This is a preference among declared capabilities, never a benchmark score.
export function rankVisualModels<T extends AtelierModel>(models: T[], action: Action, count = 1) {
    return models.filter(model => {
        if (model.maxImages != null && model.maxImages < count) return false;
        if (action === "animate" && model.motionKind !== "image") return !!model.supportsFirstFrame && (!model.durations.length || model.durations.some(value => +value > 0 && +value <= 6));
        if (count === 0) return true;
        if (action === "layers" && !model.supportsImageLayers) return false;
        return !!model.supportsImageReference;
    }).sort((a, b) => priority(b, action) - priority(a, action));
}

export function numericAspect(ratio?: string) {
    const [w, h] = (ratio ?? "").split(":").map(Number);
    return w > 0 && h > 0 ? w / h : undefined;
}

export function routeFor(model: AtelierModel, action: Action, width: number, height: number): EditRoute {
    const motionKind = action === "animate" ? model.motionKind ?? "video" : undefined;
    const video = motionKind === "video";
    const aspect = width && height ? width / height : 1;
    // Prefer a declared matching ratio for a near-standard raster (e.g. 1456×816).
    // Otherwise let an adaptive model follow the supplied canvas exactly.
    const ratioError = (value: string) => {
        const exact = numericAspect(value);
        return exact ? Math.abs(Math.log(exact / aspect)) : 0.012;
    };
    const ratios = model.ratios.filter(value => numericAspect(value) || value === "auto" || value === "adaptive").sort((a, b) => ratioError(a) - ratioError(b));
    const desired = video ? 1080 : Math.max(width, height) > 2304 ? 4 : 2;
    const distance = (value: string) => {
        const px = parseFloat(value);
        return !Number.isFinite(px) ? 10000 : px >= desired ? px - desired : desired * 2 - px;
    };
    const resolutions = [...model.resolutions].sort((a, b) => distance(a) - distance(b));
    const durations = video ? model.durations.filter(value => +value > 0 && +value <= 6).sort((a,b) => Math.abs(+a-5) - Math.abs(+b-5)) : [];
    const limits = model.limits ?? {};
    for (const ratio of ratios.length ? ratios : [undefined]) {
        for (const resolution of resolutions.length ? resolutions : [undefined]) {
            for (const duration of durations.length ? durations : [undefined]) {
                const values: Record<string, string | undefined> = { ratio, resolution, durationSeconds: duration, first_frame_image: video ? "present" : undefined, effort: model.effort };
                if (!Object.entries(limits).every(([key, by]) => !values[key] || Object.entries(by).every(([from, rules]) => {
                    const allowed = rules[values[from] ?? ""];
                    return !allowed || allowed.includes(values[key]!);
                }))) continue;
                return { label: model.label, motionKind, ratio, resolution, duration: duration ? +duration : undefined,
                    quality: model.highestQuality, effort: model.effort, nativeMask: !!model.supportsMask && (action === "expand" || action === "mask") };
            }
        }
    }
    throw Error("此模型没有适合当前任务的参数组合，请更换处理方式。");
}

export function imageToolOptions(model: AtelierModel, width: number, height: number) {
    const route = routeFor(model, "redraw", width, height);
    return { count: 1, aspectRatio: route.ratio, quality: route.quality, resolution: route.resolution, effort: route.effort };
}
