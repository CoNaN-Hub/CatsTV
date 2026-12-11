import { App, Select } from "antd";
import { useState } from "react";
import { ImageSizePicker } from "@/components/image-size-picker";
import { ChannelModelMenu, useChannelModelOptions } from "@/components/channel-model-menu";
import { AppModal } from "@/components/ui/product/app-modal";
import { readAssistantGenerationPreferences, saveAssistantGenerationPreferences, type AssistantGenerationPreferences, type AssistantMediaPreference } from "@/lib/canvas/assistant-generation-preferences";
import { modelCapabilityConfigFor, normalizeVideoValue } from "@/lib/model-capabilities";
import { imageResolutionUsesQuality } from "@/lib/image-size-presets";
import { defaultImageParamsForModel } from "@/lib/model-selection";
import { selectableModelsByCapability, useEffectiveConfig } from "@/stores/use-config-store";

export function CanvasAssistantGenerationPreferences({ canvasId, sessionId, onClose }: {
    canvasId: string;
    sessionId: string | null;
    onClose: () => void;
}) {
    const config = useEffectiveConfig();
    const { message } = App.useApp();
    const [preferences, setPreferences] = useState(() => readAssistantGenerationPreferences(canvasId, sessionId));
    const imageModels = selectableModelsByCapability(config, "image");
    const videoModels = selectableModelsByCapability(config, "video");
    const imageOptions = useChannelModelOptions(config, imageModels, preferences.image?.model);
    const videoOptions = useChannelModelOptions(config, videoModels, preferences.video?.model);
    const setKind = (kind: keyof AssistantGenerationPreferences, value?: AssistantMediaPreference) => {
        setPreferences(current => ({ ...current, [kind]: value }));
    };

    return <AppModal open title="本对话生成偏好" okText="保存偏好" cancelText="取消" onCancel={onClose} onOk={() => {
        saveAssistantGenerationPreferences(canvasId, sessionId, preferences);
        message.success("已保存本对话的生成偏好");
        onClose();
    }}>
        <div className="canvas-assistant-media-preferences">
            {(["image", "video"] as const).map(kind => {
                const label = kind === "image" ? "图片" : "视频";
                const choice = preferences[kind];
                const models = kind === "image" ? imageModels : videoModels;
                const profile = choice ? modelCapabilityConfigFor(config, choice.model) : undefined;
                const modelOptions = kind === "image" ? imageOptions : videoOptions;
                return <section key={kind}>
                    <span>{label}模型</span>
                    <ChannelModelMenu label={`${label}模型`} resetLabel="沿用节点设置" options={modelOptions} value={choice?.model}
                        placeholder={choice && !models.includes(choice.model) ? `${choice.model}（当前不可用）` : "沿用节点设置"} onSelect={model => {
                            if (!model) { setKind(kind); return; }
                            const next = modelCapabilityConfigFor(config, model);
                            if (kind === "image" && next.image) {
                                const initial = defaultImageParamsForModel(config, model);
                                setKind(kind, { model, size: next.image.size.parameter === "none" ? undefined : initial.size,
                                    resolution: next.image.quality.supported ? initial.quality : undefined });
                            } else if (kind === "video" && next.video) {
                                const initial = normalizeVideoValue(next.video, {});
                                setKind(kind, { model, size: next.video.ratios.length ? initial.ratio : undefined,
                                    resolution: next.video.resolutions.length ? initial.resolution : undefined });
                            } else {
                                setKind(kind, { model });
                            }
                        }} />
                    {choice && models.includes(choice.model) && (kind === "image" ? profile?.image && <>
                        <ImageSizePicker key={choice.model} profile={profile.image} size={choice.size || "auto"} quality={choice.resolution}
                            onChange={(size, quality) => setKind(kind, { ...choice, size, resolution: quality ?? choice.resolution })} />
                        {profile.image.quality.supported && !imageResolutionUsesQuality(profile.image) ? <label>
                            {profile.image.quality.values.some(value => /^\d+k$/i.test(value)) ? "图片分辨率" : "图片质量"}
                            <Select aria-label="图片质量或分辨率" className="canvas-assistant-image-quality" value={choice.resolution}
                                options={profile.image.quality.values.map(value => ({ value }))}
                                onChange={resolution => setKind(kind, { ...choice, resolution })} />
                        </label> : null}
                    </> :
                        <div className="canvas-assistant-video-preferences">
                            {profile?.video?.ratios.length ? <label>视频画幅<Select aria-label="视频画幅" value={choice.size}
                                options={profile.video.ratios.map(value => ({ value }))}
                                onChange={size => setKind(kind, { ...choice, size })} /></label> : null}
                            {profile?.video?.resolutions.length ? <label>视频分辨率<Select aria-label="视频分辨率" value={choice.resolution}
                                options={profile.video.resolutions.map(value => ({ value }))}
                                onChange={resolution => setKind(kind, { ...choice, resolution })} /></label> : null}
                        </div>)}
                </section>;
            })}
        </div>
    </AppModal>;
}
