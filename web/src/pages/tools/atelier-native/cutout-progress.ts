import type { RepairStep } from "./cutout-repair";
import type { Target } from "./cutout-repair-targets";
import type { RasterLayer } from "./psd-project";

export type CutoutResult = { key: string; layer: RasterLayer };

export function resultKey(scope: string, target: Target, mode: "complete" | "extract") {
    return JSON.stringify([scope, target.id, target.name.trim(), target.box, target.occlusion.trim(), mode]);
}

export function backgroundKey(scope: string, targets: Target[], masks: Map<string, RasterLayer>) {
    return JSON.stringify([scope, targets.map(target => [target.id, target.name.trim(), target.box, masks.get(target.id)?.id])]);
}

// Keep the original layer geometry for background masks even if the editor subsequently moves a layer.
export function cutoutProgress(scope: string, batch: RepairStep[], latest: Map<string, CutoutResult>, layers: RasterLayer[]) {
    const masks = new Map<string, RasterLayer>();
    const present = new Set(layers.map(layer => layer.id));
    const remaining: RepairStep[] = [];
    for (const step of batch) {
        if (step.mode === "background") {
            // A background is the last step. Any missing foreground changes its blend.
            const background = latest.get("background");
            if (remaining.length || !background || !present.has(background.layer.id) ||
                background.key !== backgroundKey(scope, step.targets, masks)) remaining.push(step);
            continue;
        }
        const saved = latest.get(step.target.id);
        if (saved && present.has(saved.layer.id) && saved.key === resultKey(scope, step.target, step.mode)) {
            masks.set(step.target.id, saved.layer);
        } else {
            remaining.push(step);
            // "仅补背景" may follow a manual extraction or completion without a batch checkbox change.
            if (saved && present.has(saved.layer.id) &&
                saved.key === resultKey(scope, step.target, step.mode === "extract" ? "complete" : "extract")) {
                masks.set(step.target.id, saved.layer);
            }
        }
    }
    return { masks, remaining };
}
