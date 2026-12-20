import { legacyAudioSlot, mediaKind } from "@/lib/canvas/media-slots";
import { App, Button, Select } from "antd";
import { useState } from "react";
import { ImageSizePicker } from "@/components/image-size-picker";
import { ChannelModelMenu, useChannelModelOptions } from "@/components/channel-model-menu";
import { AppModal } from "@/components/ui/product/app-modal";
import { readAssistantGenerationPreferences, saveAssistantGenerationPreferences, type AssistantGenerationPreferences, type AssistantMediaPreference } from "@/lib/canvas/assistant-generation-preferences";
import { modelCapabilityConfigFor, normalizeVideoValue } from "@/lib/model-capabilities";
import { imageResolutionUsesQuality } from "@/lib/image-size-presets";
import { defaultImageParamsForModel } from "@/lib/model-selection";
import type { LocalCreationProvider } from "@/services/api/local-creation";
import { selectableModelsByCapability, useEffectiveConfig } from "@/stores/use-config-store";
import { AssistantLocalMediaSettings, localMediaPreference, useAssistantLocalMediaOptions } from "./assistant-local-media-options";
import { resolvedTurnPreferences, useNativeModelOptions } from "./use-native-model-settings";

function mediaLabel({ channelLabel, label }: { channelLabel: string; label: string }) {
    return label.startsWith(channelLabel + " ") || label === channelLabel ? label : channelLabel + " · " + label;
}

export function CanvasAssistantGenerationPreferences({ canvasId, sessionId, onClose, allowLocal = false, defaults, onManage, onExternal }: {
    canvasId: string;
    sessionId: string | null;
    onClose: () => void;
    allowLocal?: boolean;
    defaults?: AssistantGenerationPreferences;
    onManage?: () => void;
    onExternal?: (provider?: LocalCreationProvider) => void;
}) {
    const config = useEffectiveConfig();
    const { message } = App.useApp();
    const [preferences, setPreferences] = useState(() => readAssistantGenerationPreferences(canvasId, sessionId));
    const imageModels = selectableModelsByCapability(config, "image");
    const videoModels = selectableModelsByCapability(config, "video");
    const audioModels = selectableModelsByCapability(config, "audio");
    const musicModels = audioModels.filter(model => legacyAudioSlot(model) === "music");
    const effectModels = audioModels.filter(model => legacyAudioSlot(model) === "soundEffect");
    const speechModels = audioModels.filter(model => legacyAudioSlot(model) === "speech");
    const musicOptions = useChannelModelOptions(config, musicModels, preferences.music?.model);
    const effectOptions = useChannelModelOptions(config, effectModels, preferences.soundEffect?.model);
    const speechOptions = useChannelModelOptions(config, speechModels, preferences.speech?.model);
    const imageOptions = useChannelModelOptions(config, imageModels, preferences.image?.model);
    const videoOptions = useChannelModelOptions(config, videoModels, preferences.video?.model);
    const manage = onManage && (() => { onClose(); onManage(); });
    const external = onExternal && ((provider?: LocalCreationProvider) => { onClose(); onExternal(provider); });
    const localOptions = useAssistantLocalMediaOptions(allowLocal, external);
    const local = {
        image: localOptions("image", preferences.image?.model ?? defaults?.image?.model),
        video: localOptions("video", preferences.video?.model ?? defaults?.video?.model),
        music: localOptions("music", preferences.music?.model ?? defaults?.music?.model),
        soundEffect: localOptions("soundEffect", preferences.soundEffect?.model ?? defaults?.soundEffect?.model),
        speech: localOptions("speech", preferences.speech?.model ?? defaults?.speech?.model),
    };
    const speech = local.speech.selected?.disabledReason ? undefined : local.speech.selected;
    const { options: speechOptionsForModel } = useNativeModelOptions(speech?.provider, "audio", speech?.settings.model, !!speech?.needsVoice);
    const voiceMissing = preferences.speech && speech?.needsVoice && speechOptionsForModel?.voiceInput !== false && !preferences.speech.voice?.trim();
    const setKind = (kind: keyof AssistantGenerationPreferences, value?: AssistantMediaPreference) => {
        setPreferences(current => ({ ...current, [kind]: value }));
    };

    return <AppModal open scrollBody title="本对话生成偏好" okText="保存偏好" okButtonProps={{ disabled: voiceMissing }} cancelText="取消" onCancel={onClose} onOk={() => {
        saveAssistantGenerationPreferences(canvasId, sessionId, resolvedTurnPreferences(preferences));
        message.success("已保存本对话的生成偏好");
        onClose();
    }}>
        <div className="canvas-assistant-media-preferences">
            <p className="canvas-assistant-meta">按对话内容调用所需模型。图片、视频、背景音乐、音效和配音可分别指定，未指定的沿用全局偏好。</p>
            {([
                ["image", "图片", imageModels, imageOptions],
                ["video", "视频", videoModels, videoOptions],
                ["music", "背景音乐", musicModels, musicOptions],
                ["soundEffect", "音效", effectModels, effectOptions],
                ["speech", "配音", speechModels, speechOptions],
            ] as const).map(([kind, label, models, modelOptions]) => {
                const choice = preferences[kind];
                const effective = choice ?? defaults?.[kind];
                const { options, emptyChannels, selected } = local[kind];
                const profile = choice && models.includes(choice.model) ? modelCapabilityConfigFor(config, choice.model) : undefined;
                const allOptions = [...modelOptions, ...options];
                const automatic = allOptions.find(item => item.value === defaults?.[kind]?.model);
                const fallback = automatic?.disabledReason ? mediaLabel(automatic) + "（暂不可用）" : automatic ? "自动 · " + mediaLabel(automatic) :
                    defaults?.[kind] ? `默认 · ${defaults[kind].model}（检测中或未连接）` : "沿用节点设置";
                const available = allOptions.some(item => !item.disabledReason);
                return <section key={kind}>
                    <div className="flex items-center justify-between gap-2">
                        <span className="shrink-0">{label}模型</span>
                        {selected && !selected.disabledReason && effective && <AssistantLocalMediaSettings kind={mediaKind(kind)} option={selected} value={effective} onChange={value => setKind(kind, value)} />}
                    </div>
                    <ChannelModelMenu label={`${label}模型`} resetLabel={fallback} options={allOptions} value={choice?.model}
                        selectedOption={choice && selected && { ...selected, label: mediaLabel(selected) + (selected.disabledReason ? "（暂不可用）" : "") }}
                        onManage={manage} emptyChannels={emptyChannels}
                        placeholder={choice && !models.includes(choice.model) ? `${choice.model}（当前不可用）` :
                            available || defaults?.[kind] ? fallback : "暂无可用模型"} onSelect={model => {
                            if (!model) { setKind(kind); return; }
                            const native = options.find(option => option.value === model);
                            if (native) { setKind(kind, localMediaPreference(native)); return; }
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
                    {kind === "speech" && voiceMissing && <p role="alert" className="canvas-assistant-meta">请在音频高级设置中填写 LibTV 音色 ID。</p>}
                    {choice && (kind === "image" || kind === "video") && models.includes(choice.model) && (kind === "image" ? profile?.image && <>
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
            {(manage || (allowLocal && external)) && <div className="flex flex-wrap items-center gap-2">
                {manage && <Button type="text" size="small" onClick={manage}>管理 API 渠道</Button>}
                {allowLocal && external && <Button type="text" size="small" onClick={() => external()}>连接本机渠道</Button>}
            </div>}
        </div>
    </AppModal>;
}
