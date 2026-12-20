import type { RasterLayer } from "./psd-project";

export const background = /^(?:background|bg|背景|背景层|底图)$/i;
export const flattened = /^(?:original|composite|merged|原图|合成图)$/i;

export function checkedElements(input: unknown): string[] {
    if (!Array.isArray(input) || input.length > 7) throw Error("请保留最多 7 个前景元素。");
    const names = input.map(item => {
        if (typeof item !== "string" || !item.trim() || item.length > 100 || /[\r\n]/.test(item)) throw Error("每个前景元素请用一行简短文字描述。");
        const name = item.trim();
        if (background.test(name) || flattened.test(name)) throw Error("只需填写前景元素，背景会单独处理。");
        return name;
    });
    if (new Set(names).size !== names.length) throw Error("请合并重复的图层，或补充位置以区分同类元素。");
    return names;
}

export type DepthTarget = { name: string; occluded: boolean; detail: string };
export type DepthStep =
    | { kind: "native" }
    | { kind: "background" }
    | { kind: "mask" | "complete"; target: DepthTarget };

export function depthTargets(input: unknown): DepthTarget[] {
    if (!Array.isArray(input) || !input.length) throw Error("未识别到独立前景，请手动填写。");
    const names = checkedElements(input.map(row => typeof row === "string" ? row : row?.name));
    return names.map((name, index) => {
        const row = input[index];
        if (typeof row === "string") return { name, occluded: false, detail: "" };
        if (typeof row.occluded !== "boolean" || (row.detail != null && typeof row.detail !== "string") ||
            (row.detail?.length ?? 0) > 400) throw Error("未能读取遮挡关系，请手动填写前景并勾选需要补全的部分。");
        return { name, occluded: row.occluded, detail: row.detail?.trim() || "" };
    });
}

export function depthSteps(native: boolean, targets: DepthTarget[]): DepthStep[] {
    if (native && !targets.some(target => target.occluded)) return [{ kind: "native" }];
    if (!targets.length) return [];
    return [{ kind: "background" }, ...targets.map((target): DepthStep => ({ kind: target.occluded ? "complete" : "mask", target }))];
}

export function stepLabel(step: DepthStep) {
    switch (step.kind) {
        case "native": return "一次拆出多个图层";
        case "background": return "补绘背景";
        case "complete": return "补全「" + step.target.name + "」";
        case "mask": return "提取「" + step.target.name + "」";
    }
}

export type SplitCheckpoint = { key: string; layers: RasterLayer[] };

// Keep the edited document order and pixels. Replacing the set of layer IDs
// (delete, merge or another split) breaks the one-to-one link to completed jobs.
export function editedCheckpoint(checkpoint: SplitCheckpoint, previous: RasterLayer[], edited: RasterLayer[]): SplitCheckpoint | undefined {
    if (previous !== checkpoint.layers || edited.length !== previous.length) return;
    const ids = new Set(edited.map(layer => layer.id));
    if (ids.size !== previous.length || previous.some(layer => !ids.has(layer.id))) return;
    return { key: checkpoint.key, layers: edited };
}

export type DepthSettings = {
    projectId?: string; sourceKey?: string; modelId?: string; plannerId?: string;
    resolution?: string; layerCount?: number; instructions: string; targets: DepthTarget[];
    native: boolean;
};

// Sequential jobs finish in layer order. Only a validated prefix of the same
// plan is reusable. No generation is retried automatically.
export function depthSplitPlan(settings: DepthSettings, checkpoint?: SplitCheckpoint) {
    const key = JSON.stringify(settings);
    const steps = depthSteps(settings.native, settings.targets);
    const kept = checkpoint?.key === key && checkpoint.layers.length < steps.length ? checkpoint.layers : [];
    return { key, kept, pending: steps.slice(kept.length), total: steps.length };
}
