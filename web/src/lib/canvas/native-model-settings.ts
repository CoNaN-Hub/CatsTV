import type { ModelField, NativeModelOptions } from "@/services/api/local-creation";
import { isVideoResolutionMatch } from "@/lib/video-generation-options";
import type { CanvasCreationSettings, CanvasNativeCreationRun } from "@/types/canvas";
import type { ImagePromptOptions } from "./image-prompt-ratio";

export const commonLabels = { ratio: "画幅", resolution: "分辨率", durationSeconds: "时长（秒）" };
export type CommonKey = keyof typeof commonLabels;

const valueLabels: Record<string, string> = {
    auto: "自动", adaptive: "自适应", on: "开启", off: "关闭", true: "开启", false: "关闭",
    minimal: "轻度", low: "低", medium: "中", high: "高", opaque: "不透明", transparent: "透明",
    normal: "标准", draft: "草稿", fast: "快速", turbo: "极速", small: "小", large: "大", xhigh: "超高", max: "最高",
};

export function valueLabel(value: string, field?: ModelField): string {
    const label = field?.labels?.[value];
    if (label && label.toLowerCase() !== "auto") return label;
    if (/^\d{1,2}x\d{1,2}$/i.test(value)) return value.replace(/x/i, ":");
    const size = /^(\d{2,5})[x*×](\d{2,5})$/i.exec(value);
    if (size) {
        const width = Number(size[1]), height = Number(size[2]);
        let a = width, b = height;
        while (b) [a, b] = [b, a % b];
        if (a) return `${width} × ${height} · ${width / a}:${height / a}`;
    }
    if (field?.key === "upscale_factor") return value + "×";
    if (field?.key === "seed" && value === "-1") return "随机";
    if (field?.key === "model" && /^niji\d+$/.test(value)) return "Niji " + value.slice(4);
    if (/^(?:png|jpeg|webp|mp4|mov|gif|mp3|wav|flac|svg|hdr|sdr)$/i.test(value)) return value.toUpperCase();
    return Object.hasOwn(valueLabels, value.toLowerCase()) ? valueLabels[value.toLowerCase()] : value;
}

// 只读本次提交的参数。节点上的 size 可能仍属于上一张图片。
export function nativeMediaFrame(run: CanvasNativeCreationRun) {
    if (run.kind !== "image" && run.kind !== "video") return;
    const size = run.modelParams?.size ?? run.request?.modelParams?.size;
    const resolution = run.resolution ?? run.request?.resolution;
    const pixels = [size, resolution].find(value => value && /^\d+\s*[x*×]\s*\d+$/i.test(value));
    const ratio = run.ratio ?? run.request?.ratio;
    return ratio && !/^(auto|adaptive)$/i.test(ratio) ? ratio : pixels ?? ratio;
}

export function nativeOutputSummary(run: CanvasNativeCreationRun) {
    const frame = nativeMediaFrame(run);
    const resolution = run.resolution ?? run.request?.resolution;
    const seconds = run.durationSeconds ?? run.request?.durationSeconds;
    return [
        frame && valueLabel(frame),
        resolution && resolution !== frame && valueLabel(resolution),
        seconds && seconds > 0 ? `${seconds} 秒` : undefined,
    ].filter(Boolean).join(" · ");
}

function rangeError(field: ModelField, value: string) {
    if (!field.range || !value) return;
    const { min, max, step } = field.range;
    const n = Number(value);
    const offset = step ? (n - Number(field.default ?? min)) / step : 0;
    if (!Number.isFinite(n) || n < min || n > max || (n !== min && Math.abs(offset - Math.round(offset)) > 1e-7)) {
        return `${field.label}应在 ${min} 到 ${max} 之间` + (step ? `，步长为 ${step}。` : "。");
    }
}

type Selections = Record<string, string>;
function matchSetting(key: CommonKey, value: string, values: string[]) {
    const exact = values.find(item => item.toLowerCase() === value.toLowerCase());
    if (exact || !value) return exact;
    if (key === "resolution") return values.find(item => isVideoResolutionMatch(item, value));
    if (key === "ratio") return values.find(item => valueLabel(item) === valueLabel(value));
}

export function settingAdjustment(requested: CanvasCreationSettings, effective: CanvasCreationSettings, durationAuto?: boolean, reset: string[] = []) {
    const changes: string[] = [];
    for (const key of Object.keys(commonLabels) as CommonKey[]) {
        const from = String(requested[key] ?? "");
        const to = String(effective[key] ?? "");
        if (!from || matchSetting(key, from, [to])) continue;
        const display = (value: string) => {
            if (!value) return key === "durationSeconds" && durationAuto ? "自动" : "由渠道决定";
            if (key === "durationSeconds") return value === "-1" ? "自动" : value + " 秒";
            if (key === "resolution" && /^\d+$/.test(value)) return value + "p";
            return valueLabel(value);
        };
        changes.push((key === "durationSeconds" ? "时长" : commonLabels[key]) + " " + display(from) + " → " + display(to));
    }
    if (reset.length) changes.push([...new Set(reset)].join("、") + "已重置");
    return changes.length ? "已按模型规格调整" + changes.join("，") + "。" : undefined;
}

function constraints(options: NativeModelOptions | undefined, key: string, current: Selections, values: string[]) {
    const cases = Object.entries(options?.limits?.[key] ?? {});
    if (!cases.length) return values;
    return values.filter(value => cases.every(([source, rules]) => {
        const allowed = rules[current[source]];
        return !Array.isArray(allowed) || allowed.includes(value);
    }));
}

// Read the draft and prompt separately. Derived defaults never overwrite completed nodes.
export function resolveNativeSettings(raw: CanvasCreationSettings, options?: NativeModelOptions, flags: ImagePromptOptions = {}, hasFirstFrame = !!raw.firstFrame) {
    const settings = { ...raw };
    let error = flags.error;
    const reset: string[] = [];
    const params = { ...raw.modelParams, ...flags.modelParams };
    const defaults = options?.defaults;
    const all = options?.extra ?? [];
    const current: Selections = {
        ratio: flags.ratio ?? raw.ratio ?? defaults?.ratio ?? "",
        resolution: raw.resolution ?? defaults?.resolution ?? "",
        durationSeconds: String(raw.durationSeconds ?? defaults?.durationSeconds ?? ""),
        first_frame_image: hasFirstFrame ? "present" : "absent",
    };
    for (const f of all) current[f.key] = params[f.key] ?? f.default ?? "";
    const lists = {
        ratio: options?.ratios ?? [], resolution: options?.resolutions ?? [],
        durationSeconds: (options?.durations ?? []).map(String),
    };
    if (options) {
        // Normalize aliases before applying the provider's combination rules.
        for (const key of ["resolution", "ratio"] as const) {
            current[key] = matchSetting(key, current[key], lists[key]) ?? current[key];
        }
        // When only resolution is explicit, resolve the dependent ratio first so a
        // model's default ratio cannot invalidate a supported resolution.
        const order: CommonKey[] = raw.resolution && !raw.ratio && !flags.ratio && options.limits?.ratio?.resolution
            ? ["ratio", "resolution", "durationSeconds"] : ["resolution", "ratio", "durationSeconds"];
        for (const key of order) {
            const available = constraints(options, key, current, lists[key]);
            lists[key] = available;
            const chosen = current[key];
            const matched = matchSetting(key, chosen, available);
            const fallback = String(defaults?.[key] ?? "");
            const compatibleDefault = matchSetting(key, fallback, available);
            current[key] = matched ?? compatibleDefault ?? (fallback && available.length === 1 ? available[0] : "");
            if (key === "ratio" && flags.ratio && !matched) {
                error = `当前模型不支持提示词中的画幅 ${flags.ratio}，请重新选择。`;
                current[key] = flags.ratio;
            }
        }
        // A list of valid pairs describes one choice, not two independent locks.
        // Let users change the ratio, then constrain resolution to that ratio.
        if (options.limits?.ratio?.resolution && options.limits.resolution?.ratio) {
            lists.ratio = constraints(options, "ratio", { ...current, resolution: "" }, options.ratios ?? [])
                .filter(ratio => constraints(options, "resolution", { ...current, ratio }, options.resolutions ?? []).length > 0);
        }
        for (const key of Object.keys(params)) {
            if (all.some(f => f.key === key)) continue;
            if (flags.modelParams?.[key]) error = "此模型不支持提示词里的版本或风格化参数，请修改提示词。";
            else reset.push("专属参数");
            delete params[key];
        }
    }
    const fields: ModelField[] = [];
    for (const f of all) {
        const hidden = Object.entries(f.hiddenWhen ?? {}).some(([key, values]) => values.includes(current[key]));
        const values = constraints(options, f.key, current, f.values ?? []);
        if (hidden || (!f.range && !values.length)) {
            if (params[f.key]) reset.push(f.label);
            delete params[f.key];
            current[f.key] = "";
            continue;
        }
        if (f.range) {
            const invalid = rangeError(f, current[f.key]);
            error ??= invalid;
            // Browsers accept .5 and 01. The provider adapter requires JSON numbers.
            if (!invalid && params[f.key]) params[f.key] = String(Number(params[f.key]));
        } else if (current[f.key] && !values.includes(current[f.key])) {
            if (flags.modelParams?.[f.key]) error = `当前模型不支持提示词里的${f.label} ${current[f.key]}，请重新选择。`;
            else {
                if (params[f.key]) reset.push(f.label);
                delete params[f.key];
                current[f.key] = f.default && values.includes(f.default) ? f.default : "";
            }
        }
        fields.push({ ...f, values });
    }
    // Lovart accepts either the pixel size in params or a top-level aspect ratio.
    if (params.size && lists.ratio.length && all.some(f => f.key === "size")) {
        if (raw.ratio || flags.ratio) error ??= "画幅和像素尺寸只能指定一项，请重新选择。";
        current.ratio = "";
    }
    settings.ratio = current.ratio || undefined;
    settings.resolution = current.resolution || undefined;
    settings.durationSeconds = Number(current.durationSeconds) || undefined;
    settings.modelParams = Object.keys(params).length ? params : undefined;
    const adjustment = settingAdjustment({ ...raw, ratio: flags.ratio ? undefined : raw.ratio }, settings, defaults?.durationAuto, reset);
    return { settings, current, fields, lists, error, adjustment };
}

export function settingsSummary(state: ReturnType<typeof resolveNativeSettings>, options?: NativeModelOptions) {
    const { settings, fields, current } = state;
    const parts = [
        settings.ratio && valueLabel(settings.ratio),
        settings.resolution && valueLabel(settings.resolution),
        settings.durationSeconds ? `${settings.durationSeconds} 秒` : options?.defaults?.durationAuto ? "时长自动" : undefined,
        settings.thinking && `思考${valueLabel(settings.thinking)}`,
    ];
    for (const field of fields) {
        const value = current[field.key];
        if (!value || (!settings.modelParams?.[field.key] && !["model", "mode", "size", "quality", "output_format", "enableSound", "generate_audio", "formats", "speed", "expression", "duration", "upscale_factor"].includes(field.key))) continue;
        const label = valueLabel(value, field);
        parts.push(["model","mode","size","output_format","formats","format","outputType"].includes(field.key) ? label : `${field.label} ${label}`);
    }
    if (settings.voice) parts.push("已指定音色");
    return parts.filter(Boolean).join(" · ");
}
