import { appQueryClient } from "@/lib/query-client";
import { getModelOptions, type NativeModelOptions } from "@/services/api/local-creation";
import type { ToolChannelModel } from "./tool-channels";

// A catalog can contain dozens of entries. Bound descriptor probes only, never generation jobs.
let active = 0;
const waiting: (() => void)[] = [];
async function inspect<T>(read: () => Promise<T>) {
    if (active >= 2) await new Promise<void>(resolve => waiting.push(resolve));
    else active++;
    try {
        return await read();
    } finally {
        const next = waiting.shift();
        if (next) next();
        else active--;
    }
}

export function descriptorQuery(model: ToolChannelModel, mode: "video" | "image") {
    const provider = model.provider;
    const edit = provider === "dreamina" && mode === "image";
    return {
        queryKey: ["model-options", provider, mode, model.rawModel, ...(edit ? ["image-edit"] : [])],
        queryFn: ({ signal }: { signal: AbortSignal }) => inspect(() => {
            signal.throwIfAborted();
            if (provider !== "dreamina" && provider !== "pippit") throw Error("无法读取模型参数。");
            return getModelOptions(provider, edit ? "image-edit" : mode, model.rawModel, signal);
        }),
        staleTime: 120_000,
        retry: false,
    };
}

export function withReferenceOptions(model: ToolChannelModel, fields: NativeModelOptions | undefined, mode: "video" | "image") {
    if (!model.inspect) return model;
    if (!fields || !fields.maxImages || (mode === "video" && !fields.loopFrames)) return;
    const efforts = fields.extra?.find(field => field.key === "effort")?.values;
    return {
        loopFrames: fields.loopFrames, effort: ["max","xhigh","high"].find(value => efforts?.includes(value)),
        ...model, maxImages: Math.min(model.maxImages, fields.maxImages), ratios: mode === "video" && fields.loopRatios?.length ? fields.loopRatios : fields.ratios ?? [],
        resolutions: fields.resolutions ?? [], durations: fields.durations?.map(String) ?? [], limits: fields.limits,
    };
}

export async function checkedToolModel(model: ToolChannelModel, mode: "video" | "image") {
    if (!model.inspect) return model;
    const data = await appQueryClient.fetchQuery(descriptorQuery(model, mode));
    const checked = withReferenceOptions(model, data, mode);
    if (!checked) throw Error(mode === "video" ? "此模型未开放首尾帧生成，请选择其他视频模型。" : "此模型未声明支持参考图，请选择其他图片模型。");
    return checked;
}
