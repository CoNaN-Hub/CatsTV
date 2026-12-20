import type { ImageEdit } from "@/lib/canvas/image-edit";
import { atelierModelOptions, type AtelierModel } from "./bridge";
import { useEffectiveToolConfig } from "./model-policy";
import { useToolModels, type ToolChannelModel } from "./tool-channels";
import { rankVisualModels } from "./visual-routing";

export function useVisualToolModels(action: ImageEdit["action"], count = 1, enabled = true) {
    const config = useEffectiveToolConfig();
    const online = enabled && action !== "cutout" && action !== "resize";
    const animate = online && action === "animate";
    const images = useToolModels("image", count, online);
    const videos = useToolModels("video", count, animate);
    const candidates: (AtelierModel | ToolChannelModel)[] = [];
    if (online) {
        const picture = [...atelierModelOptions(config, "image"), ...images.models];
        if (animate) {
            const video = [...atelierModelOptions(config, "video"), ...videos.models];
            candidates.push(...video.map(model => ({ ...model, motionKind: "video" as const })));
            candidates.push(...picture.map(model => ({ ...model, motionKind: "image" as const })));
        } else candidates.push(...picture);
    }
    return {
        models: rankVisualModels(candidates, action, count),
        loading: images.loading || videos.loading,
        browserIssue: animate ? images.browserIssue : undefined,
        issue: images.issue || (animate && videos.issue),
        refresh: () => { images.refresh(); if (animate) videos.refresh(); },
    };
}
