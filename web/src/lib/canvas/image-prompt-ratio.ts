import type { LocalCreationKind, LocalCreationStatus } from "@/services/api/local-creation";

// Explicit switches only. A scene can contain a clock, a version, or another screen's dimensions.
const aspectFlag = /(^|\s)(--(?:ar|aspect))(?=\s|=|$)(?:(?:\s*=\s*|\s+)(\d{1,5})\s*[:：]\s*(\d{1,5})(?=\s|$|[，。；,;!！]|\.(?!\d)))?/gi;
const versionFlag = /(^|\s)--(niji|v|version)(?=\s|=|$)(?:(?:\s*=\s*|\s+)(\d{1,3}(?:\.\d+)?)(?=\s|$|[，。；,;!！]|\.(?!\d)))?/gi;
const styleFlag = /(^|\s)--(s|stylize)(?=\s|=|$)(?:(?:\s*=\s*|\s+)(\d{1,8})(?=\s|$|[，。；,;!！]|\.(?!\d)))?/gi;

export type ImagePromptOptions = { ratio?: string; modelParams?: Record<string, string>; error?: string };

export function imagePromptOptions(status: LocalCreationStatus | undefined, kind: LocalCreationKind, model: string | undefined, prompt: string): ImagePromptOptions {
    if (kind !== "image" || !model || !status?.imagePromptRatioModels?.includes(model)) return {};
    const result: ImagePromptOptions = {};
    for (const [, , , width, height] of prompt.matchAll(aspectFlag)) {
        if (!Number(width) || !Number(height)) return { error: "请补全提示词里的画幅，例如 --ar 16:9。" };
        const value = String(Number(width)) + ":" + Number(height);
        if (result.ratio && result.ratio !== value) return { error: "提示词里有多个不同的画幅，请只保留一个。" };
        result.ratio = value;
    }
    for (const [, , flag, version] of prompt.matchAll(versionFlag)) {
        if (!version) return { error: "请补全模型版本，例如 --niji 8 或 --v 7。" };
        const value = (flag.toLowerCase() === "niji" ? "niji" : "v") + version;
        if (result.modelParams?.model && result.modelParams.model !== value) return { error: "提示词里有多个不同的模型版本，请只保留一个。" };
        result.modelParams = { model: value };
    }
    for (const [, , , amount] of prompt.matchAll(styleFlag)) {
        if (!amount) return { error: "请填写整数风格化强度，例如 --s 200。" };
        const value = String(Number(amount));
        if (result.modelParams?.stylize && result.modelParams.stylize !== value) return { error: "提示词里有多个不同的风格化强度，请只保留一个。" };
        result.modelParams = { ...result.modelParams, stylize: value };
    }
    return result;
}

// Manual changes edit only existing flags. Keep the prompt and the structured request in sync.
export function changeImagePromptOption(prompt: string, key: string, value?: string) {
    if (key === "model") return prompt.replace(versionFlag, (_match, space) => {
        if (!value) return "";
        return space + (value.startsWith("niji") ? "--niji " + value.slice(4) : "--v " + value.replace(/^v/, ""));
    });
    if (key === "stylize") return prompt.replace(styleFlag, (_match, space, flag) => value ? space + "--" + flag + " " + value : "");
    if (key === "ratio") return prompt.replace(aspectFlag, (_match, space, flag) => value ? space + flag + " " + value : "");
    return prompt;
}
