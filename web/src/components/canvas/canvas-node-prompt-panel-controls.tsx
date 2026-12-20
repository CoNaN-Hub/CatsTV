import { Button, InputNumber } from "antd";
import { useId, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowUp, Ellipsis, Link2, LoaderCircle } from "lucide-react";

import { GenerationCostLabel, useGenerationCostEstimateState } from "@/components/generation/generation-cost-badge";
import { creationModelBrand } from "@/lib/creation-channels";
import { ModelIcon } from "@/components/model-picker";
import { ApiChannelIcon, ChannelModelMenu, useChannelModelOptions } from "@/components/channel-model-menu";
import type { useCanvasNativeNodeControls } from "@/pages/canvas/canvas-native-node-controls";
import { Tooltip } from "@/components/ui/base/tooltip";
import { buildCanvasGenerationRequirements, buildGenerationConfig as buildNodeConfig, videoModelSelectionPatch } from "@/lib/canvas/canvas-generation-config";
import { settingAdjustment } from "@/lib/canvas/native-model-settings";
import type { CanvasTheme } from "@/lib/canvas-theme";
import { canvasNodeCostTarget, formatInlineCostEstimate, type InlineCostDisplay } from "@/lib/generation-cost-estimate";
import { modelCapabilityConfigFor } from "@/lib/model-capabilities";
import {
    configuredModelDisplayName,
    defaultImageParamsForModel,
    modelCompatibilityError,
    modelRequestOptions,
    resolveModelGenerationDefaults,
    type ModelRequirements,
} from "@/lib/model-selection";
import { navigateToSettings } from "@/lib/settings-navigation";
import { videoSettingsConstraints } from "@/lib/video-settings-constraints";
import type { Asset } from "@/stores/use-asset-store";
import { generationNames } from "@/pages/canvas/model-setup";
import { useConfigStore, isChannelModelEnabled, modelIcon, modelOptionName, resolveModelChannel, selectableModelsByCapability, type AiConfig, type ModelChannel } from "@/stores/use-config-store";
import { useCreationPreferencesStore } from "@/stores/use-creation-preferences-store";
import type { CanvasConnection, CanvasCreationSettings, CanvasGenerationMode, CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";
import { CanvasAudioSettingsPopover, type CanvasAudioSettingKey } from "./canvas-audio-settings-popover";
import { CanvasCameraControlPopover } from "./canvas-camera-control-popover";
import { CanvasH3Controls, CanvasH3UnsupportedFrames } from "./canvas-h3-controls";
import { CanvasImageSettingsPopover } from "./canvas-image-settings-popover";
import { resolveCanvasNodeGenerationPreview } from "./canvas-node-generation";
import { ReferenceToolsPopover } from "./canvas-node-reference-shelf";
import { CanvasPromptFontControl } from "./canvas-prompt-font-control";
import { CanvasVideoSettingsPopover } from "./canvas-video-settings-popover";

export type CanvasNodeGenerationPanelPreview = {
    config: AiConfig;
    requirements: ModelRequirements;
    availableModels: string[];
    resolvedRequirements: ModelRequirements;
    priceChannel: ModelChannel;
    costDisplay: InlineCostDisplay | null;
    costRefreshing: boolean;
    currentModelCompatibilityError: string;
    livePreflightError: string;
    isSubmitDisabled: boolean;
};

export function useCanvasNodeGenerationPreview({
    globalConfig,
    node,
    mode,
    prompt,
    referenceNodes,
    referenceConnections,
    assets,
    simpleMode,
    isRunning,
}: {
    globalConfig: AiConfig;
    node: CanvasNodeData;
    mode: CanvasGenerationMode;
    prompt: string;
    referenceNodes: CanvasNodeData[];
    referenceConnections: CanvasConnection[];
    assets: Asset[];
    simpleMode: boolean;
    isRunning: boolean;
}): CanvasNodeGenerationPanelPreview {
    const { inputSummary, preflightError } = useMemo(
        () => resolveCanvasNodeGenerationPreview(node, mode, prompt, referenceNodes, referenceConnections, assets),
        [assets, mode, node, prompt, referenceConnections, referenceNodes],
    );
    const preferredReferenceMode = useCreationPreferencesStore((state) => state.preferences.videoReferenceMode ?? "all");
    const requirements = buildCanvasGenerationRequirements(globalConfig, node, mode, inputSummary, preferredReferenceMode);
    const config = buildNodeConfig(globalConfig, node, mode, requirements);
    const availableModels = selectableModelsByCapability(config, mode);
    const resolvedRequirements: ModelRequirements = {
        ...requirements,
        options: modelRequestOptions(config, mode),
        videoSeconds: mode === "video" ? config.videoSeconds : undefined,
    };
    const priceChannel = resolveModelChannel(config, config.model);
    const unavailable = Boolean(config.model) && !isChannelModelEnabled(priceChannel, config.model);
    const livePreflightError = unavailable
        ? "此节点的 API 或模型已停用或移除。请选择其他模型，或在「API 接入」中重新启用。"
        : preflightError;
    const currentModelCompatibilityError = !unavailable && !simpleMode && availableModels.length && config.model
        ? modelCompatibilityError(config, config.model, { ...requirements, videoSeconds: undefined, imageSize: undefined, options: undefined })
        : "";
    const costTarget = useMemo(
        () => unavailable ? null : canvasNodeCostTarget({
            mode,
            config,
            referenceImages: (requirements.input?.imageCount || 0) + (requirements.input?.characterCount || 0),
            referenceVideos: requirements.input?.videoCount || 0,
            prompt,
        }),
        [config, mode, prompt, requirements.input?.characterCount, requirements.input?.imageCount, requirements.input?.videoCount, unavailable],
    );
    const { estimate, previousEstimate } = useGenerationCostEstimateState(costTarget, { refreshKey: priceChannel.modelProfiles?.length || 0 });
    const previousImagePrice = mode === "image" ? previousEstimate : null;
    const costRefreshing = Boolean(previousImagePrice?.label);
    const costDisplay = useMemo(() => {
        if (costRefreshing) return { label: "估算中…", tooltip: "正在更新当前参数的费用预估" };
        const display = formatInlineCostEstimate(estimate);
        if (!display) return null;
        const label = display.label.replace(/^预计\s*/, "");
        return { label, tooltip: display.tooltip };
    }, [estimate, costRefreshing]);
    const isSubmitDisabled = !isRunning && (!prompt.trim() || Boolean(currentModelCompatibilityError) || Boolean(livePreflightError));
    return {
        config,
        requirements,
        availableModels,
        resolvedRequirements,
        priceChannel,
        costDisplay,
        costRefreshing,
        currentModelCompatibilityError,
        livePreflightError,
        isSubmitDisabled,
    };
}

export function CanvasNodePromptWarnings({
    config,
    currentModelCompatibilityError,
    livePreflightError,
    persistedPreflightError,
    needsRecoverySection,
    theme,
    onOpenGenerationHistory,
    onCreateGenerationReplacement,
}: {
    config: AiConfig;
    currentModelCompatibilityError: string;
    livePreflightError: string;
    persistedPreflightError?: string;
    needsRecoverySection: boolean;
    theme: CanvasTheme;
    onOpenGenerationHistory?: () => void;
    onCreateGenerationReplacement?: () => void;
}) {
    return (
        <>
            {currentModelCompatibilityError ? (
                <p role="status" className="mx-2.5 my-2 whitespace-pre-wrap break-words" style={{ color: "var(--status-warning)" }}>
                    当前模型（{configuredModelDisplayName(config, config.model)}）{currentModelCompatibilityError}，请切换兼容模型或调整已连接的参考素材。
                </p>
            ) : livePreflightError ? (
                <p role="status" className="mx-2.5 my-2 whitespace-pre-wrap break-words" style={{ color: "var(--status-warning)" }}>
                    {livePreflightError}
                </p>
            ) : null}
            {persistedPreflightError && persistedPreflightError !== livePreflightError ? (
                <p role="alert" className="mx-2.5 my-2 whitespace-pre-wrap break-words" style={{ color: theme.accent.danger }}>
                    未开始生成：{persistedPreflightError}
                </p>
            ) : null}
            {needsRecoverySection && (onOpenGenerationHistory || onCreateGenerationReplacement) ? (
                <section aria-label="生成恢复" className="mx-2.5 my-2">
                    <p style={{ color: theme.node.muted }}>可以取回已有结果，或保留原节点、新建节点继续。</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                        {onOpenGenerationHistory ? <Button className="min-h-10" onClick={onOpenGenerationHistory}>查看生成历史</Button> : null}
                        {onCreateGenerationReplacement ? <Button className="min-h-10" onClick={onCreateGenerationReplacement}>新建节点继续</Button> : null}
                    </div>
                </section>
            ) : null}
        </>
    );
}

export function CanvasNodePromptFooterControls({
    expanded,
    inline,
    simpleMode,
    mode,
    node,
    globalConfig,
    preview,
    native,
    presetControl,
    presetOpen,
    activeReferenceCount,
    canAutoMention,
    autoLinkEnabled,
    autoLinkLabel,
    pickConnectActive,
    isRunning,
    controlsSupported,
    middleFrameSupported,
    endFrameSupported,
    theme,
    onAutoMention,
    onAutoLinkEnabledChange,
    onTogglePickConnect,
    onClosePreset,
    onConfigChange,
    onImageSettingsOpenChange,
    onSubmit,
}: {
    expanded: boolean;
    inline: boolean;
    simpleMode: boolean;
    mode: CanvasGenerationMode;
    node: CanvasNodeData;
    globalConfig: AiConfig;
    preview: CanvasNodeGenerationPanelPreview;
    native: ReturnType<typeof useCanvasNativeNodeControls>;
    presetControl: ReactNode;
    presetOpen: boolean;
    activeReferenceCount: number;
    canAutoMention: boolean;
    autoLinkEnabled: boolean;
    autoLinkLabel: string;
    pickConnectActive: boolean;
    isRunning: boolean;
    controlsSupported: boolean;
    middleFrameSupported: boolean;
    endFrameSupported: boolean;
    theme: CanvasTheme;
    onAutoMention: () => void;
    onAutoLinkEnabledChange: (enabled: boolean) => void;
    onTogglePickConnect: () => void;
    onClosePreset: () => void;
    onConfigChange: (nodeId: string, patch: Partial<CanvasNodeMetadata>) => void;
    onImageSettingsOpenChange?: (open: boolean) => void;
    onSubmit: () => void;
}) {
    const rememberImageSettings = useCreationPreferencesStore((state) => state.rememberImageSettings);
    const toolsId = useId();
    const [toolsOpen, setToolsOpen] = useState(false);
    const [apiAdjustment, setApiAdjustment] = useState<string>();
    const showTools = toolsOpen || presetOpen;
    const { config, requirements, availableModels, resolvedRequirements } = preview;
    const nativeAction = native.action;
    const ready = useConfigStore(state => state.isAiConfigReady);
    const needsSetup = !nativeAction && !isRunning && !ready(config, config.model || "");
    const setupMessage = generationNames[mode] + (config.model ? "的渠道未连接或未启用" : "需要选择模型");
    const costDisplay = nativeAction ? null : preview.costDisplay;
    const isSubmitDisabled = nativeAction?.disabled ?? preview.isSubmitDisabled;
    const monochromeAccent = theme.node.activeStroke;
    const actionLabel = isRunning ? "生成中" : nativeAction?.label ?? "生成";

    const submitControl = nativeAction?.overrideSubmit ?? (() => {
        const button = (
            <Button
                type="text"
                className="canvas-node-composer-submit canvas-node-composer-submit-canvas"
                disabled={isRunning || isSubmitDisabled}
                style={
                    {
                        color: isSubmitDisabled ? theme.node.faint : theme.node.text,
                        "--canvas-composer-submit-action": isSubmitDisabled ? theme.toolbar.itemHover : monochromeAccent,
                        "--canvas-composer-submit-action-fg": isSubmitDisabled ? theme.node.faint : theme.canvas.background,
                    } as CSSProperties
                }
                onClick={onSubmit}
                aria-label={actionLabel}
                title={needsSetup ? setupMessage : preview.livePreflightError && !nativeAction ? preview.livePreflightError : actionLabel}
            >
                <span className="canvas-node-composer-submit-action" aria-hidden>
                    {isRunning ? <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" /> : <ArrowUp className="size-3.5" strokeWidth={2.4} />}
                </span>
            </Button>
        );
        return (
            <div
                aria-busy={preview.costRefreshing || undefined}
                className={costDisplay ? "inline-flex h-8 shrink-0 items-center rounded-full pl-2.5" : "inline-flex h-8 shrink-0 items-center"}
                style={costDisplay ? { background: "var(--canvas-composer-control-surface)" } : undefined}
            >
                {costDisplay ? (
                    <GenerationCostLabel
                        display={costDisplay}
                        className={`canvas-node-composer-submit-cost pr-1 font-medium${mode === "image" ? " canvas-image-submit-cost" : ""}`}
                        style={{ color: isSubmitDisabled ? theme.node.muted : theme.node.text }}
                    />
                ) : null}
                {button}
            </div>
        );
    })();

    const videoCapabilities = mode === "video" ? modelCapabilityConfigFor(config, config.model).video : undefined;

    const settingsControl = nativeAction ? nativeAction.settingsControl : simpleMode || (!config.model && mode !== "text") ? null : mode === "text" ? (
        <Tooltip title="文本生成份数（默认 1，可在生成配置中调整）">
            <InputNumber
                size="small"
                variant="borderless"
                min={1}
                max={15}
                value={Math.max(1, Math.min(15, Math.floor(Math.abs(Number(node.metadata?.textCount) || 1))))}
                onChange={(value) => onConfigChange(node.id, { textCount: Math.max(1, Math.min(15, Math.floor(Math.abs(Number(value)) || 1))) })}
                aria-label="文本生成份数"
                className="!w-14 !h-7 [&_.ant-input-number-input]:!text-[length:var(--canvas-composer-ui-fs)] [&_.ant-input-number-input]:!leading-[var(--canvas-composer-ui-lh)]"
            />
        </Tooltip>
    ) : mode === "image" ? (
        <CanvasImageSettingsPopover
            config={config}
            buttonClassName="canvas-node-composer-settings-trigger [&>span]:min-w-0 [&_.lucide]:!size-3"
            onConfigChange={(key, value) => {
                setApiAdjustment(undefined);
                rememberImageSettings(imagePreferencePatch(key, value));
                onConfigChange(node.id, key === "count" ? { count: Number(value) || 1 } : { [key]: value });
            }}
            onMissingConfig={() => navigateToSettings({ continueCreation: true })}
            onOpenChange={expanded ? undefined : onImageSettingsOpenChange}
        />
    ) : mode === "video" ? (
        <CanvasVideoSettingsPopover
            config={config}
            taskConstraints={videoSettingsConstraints(config, {
                imageCount: requirements.input?.imageCount,
                characterCount: requirements.input?.characterCount,
                videoCount: requirements.input?.videoCount,
                audioCount: requirements.input?.audioCount,
            }, node.metadata)}
            buttonClassName="canvas-node-composer-settings-trigger [&>span]:min-w-0 [&_.lucide]:!size-3"
            onConfigChange={(key, value) => {
                setApiAdjustment(undefined);
                onConfigChange(node.id, videoConfigPatch(key, value));
            }}
        >
            {controlsSupported ? (
                <CanvasH3Controls
                    controls={videoCapabilities?.controls}
                    durationConfig={videoCapabilities?.duration}
                    value={node.metadata?.videoH3Options}
                    onChange={(videoH3Options) => onConfigChange(node.id, { videoH3Options })}
                />
            ) : null}
            {(requirements.input?.videoCount || 0) > 0 && (videoCapabilities?.operations.includes("extend") || videoCapabilities?.operations.includes("inpaint")) ? (
                <div className="space-y-1.5 border-t pt-2.5" style={{ borderColor: theme.toolbar.border }}>
                    <div style={{ color: theme.node.muted }}>参考视频模式</div>
                    <div className="grid grid-cols-3 gap-1.5">
                        {([
                            { value: undefined, label: "参考生成" },
                            { value: "extend", label: "视频续写" },
                            { value: "inpaint", label: "视频局部修改" },
                        ] as const).map((item) => {
                            const active = (node.metadata?.videoEditOperation || undefined) === item.value;
                            return (
                                <button
                                    key={item.label}
                                    type="button"
                                    className="h-8 cursor-pointer rounded-md px-1.5 transition-colors"
                                    style={{ background: active ? theme.toolbar.activeBg : theme.toolbar.itemHover, color: theme.node.text }}
                                    onMouseDown={(event) => event.stopPropagation()}
                                    onClick={() => onConfigChange(node.id, { videoEditOperation: item.value, size: item.value ? "adaptive" : node.metadata?.size })}
                                >
                                    {item.label}
                                </button>
                            );
                        })}
                    </div>
                </div>
            ) : null}
            <CanvasH3UnsupportedFrames
                metadata={node.metadata}
                middleFrameSupported={middleFrameSupported}
                endFrameSupported={endFrameSupported}
                onChange={(patch) => onConfigChange(node.id, patch)}
            />
        </CanvasVideoSettingsPopover>
    ) : mode === "audio" ? (
        <CanvasAudioSettingsPopover
            config={config}
            buttonClassName="canvas-node-composer-settings-trigger [&>span]:min-w-0 [&_.lucide]:!size-3"
            onConfigChange={(key, value) => onConfigChange(node.id, audioConfigPatch(key, value))}
        />
    ) : null;

    const referenceControl = !expanded && !inline && (
        <Tooltip title={pickConnectActive ? "点击画布节点引用，按 Esc 退出" : "点选连线引用"}>
            <button
                type="button"
                aria-pressed={pickConnectActive}
                aria-label="点选连线引用"
                className="canvas-node-composer-header-action grid size-7 shrink-0 place-items-center rounded-md"
                style={pickConnectActive ? { background: monochromeAccent, color: theme.canvas.background } : undefined}
                onClick={onTogglePickConnect}
            >
                <Link2 className="size-3.5" aria-hidden="true" />
            </button>
        </Tooltip>
    );
    const toolsControl = (
        <button
            type="button"
            className="canvas-node-composer-header-action grid size-7 shrink-0 place-items-center rounded-md"
            aria-label="更多工具"
            aria-expanded={showTools}
            aria-controls={toolsId}
            title="更多工具"
            onClick={() => {
                if (presetOpen) onClosePreset();
                setToolsOpen(!showTools);
            }}
        >
            <Ellipsis className="size-4" aria-hidden="true" />
        </button>
    );

    const tools = (
        <div id={toolsId} hidden={!showTools} className="canvas-node-composer-extra-tools" role="group" aria-label="提示词工具">
            {showTools ? (
                <>
                    {presetControl}
                    <ReferenceToolsPopover
                        canAutoMention={canAutoMention}
                        autoLinkEnabled={autoLinkEnabled}
                        onAutoMention={onAutoMention}
                        onAutoLinkEnabledChange={onAutoLinkEnabledChange}
                        pickConnectActive={pickConnectActive}
                        onTogglePickConnect={onTogglePickConnect}
                        accent={monochromeAccent}
                        compact={simpleMode || !expanded}
                        label={autoLinkLabel}
                    />
                    {!simpleMode && (mode === "image" || mode === "video") ? (
                        <CanvasCameraControlPopover
                            cameraControl={node.metadata?.cameraControl}
                            onCameraControlChange={(cameraControl) => onConfigChange(node.id, { cameraControl })}
                            theme={theme}
                            compact={!expanded}
                            label={mode === "video" ? "运镜" : undefined}
                        />
                    ) : null}
                    {!inline && <CanvasPromptFontControl />}
                </>
            ) : null}
        </div>
    );

    const selectionRequirements = { ...resolvedRequirements, videoSeconds: undefined, imageSize: undefined, options: undefined };
    const apiOptions = useChannelModelOptions(config, availableModels, native.active ? undefined : config.model).map(option => {
        const label = configuredModelDisplayName(config, option.value);
        const icon = modelIcon(config, option.value) || creationModelBrand(modelOptionName(option.value)) || creationModelBrand(label);
        return {
            ...option, label,
            icon: icon ? <ModelIcon icon={icon} /> : <ApiChannelIcon channel={config.channels.find(channel => channel.id === option.channelId)} />,
            disabledReason: modelCompatibilityError(config, option.value, selectionRequirements),
        };
    });
    const modelControl = simpleMode && !native.hasNativeProviders && config.model && availableModels.includes(config.model) ? (
        <span className="min-w-0 truncate px-2" style={{ color: theme.node.muted }}>
            {activeReferenceCount ? `已连接 ${activeReferenceCount} 个素材` : "将使用默认模型与参数"}
        </span>
    ) : (
        <div className="canvas-node-composer-model">
            <ChannelModelMenu
                variant="node"
                channelPreferenceKey={mode}
                label="生成模型"
                placeholder="选择生成模型"
                value={native.active?.value ?? config.model}
                selectedOption={native.active}
                options={[...apiOptions, ...native.options]}
                emptyChannels={native.emptyChannels}
                configuredChannels={config.channels}
                disabled={native.configLocked}
                onOpenChange={native.setMenuOpen}
                onManage={() => navigateToSettings({ section: "channels", continueCreation: true })}
                onSelect={(model) => {
                    setApiAdjustment(undefined);
                    if (native.selectModel(model)) return;
                    if (!apiOptions.some(option => option.value === model && !option.disabledReason)) return;
                    const patch: Partial<CanvasNodeMetadata> = mode === "video" ? videoModelSelectionPatch(globalConfig, model) :
                        mode === "image" ? { model, ...defaultImageParamsForModel(config, model) } : { model };
                    if (nativeAction) {
                        patch.creationModelSelection = null;
                        if (mode === "image" || mode === "video") {
                            const carried = nativeToApiSettings(globalConfig, model, mode, nativeAction.requestedSettings);
                            Object.assign(patch, carried.patch);
                            setApiAdjustment(carried.adjustment);
                        }
                    }
                    if (mode === "image") {
                        const nextConfig = buildNodeConfig(globalConfig, { ...node, metadata: { ...node.metadata, ...patch } }, mode, { ...requirements, options: undefined });
                        rememberImageSettings({ model: nextConfig.model, ratio: nextConfig.size, quality: nextConfig.quality, count: nextConfig.count, transparentBackground: nextConfig.transparentBackground });
                    }
                    onConfigChange(node.id, patch);
                }}
            />
        </div>
    );

    const footerActions = <div className="canvas-node-composer-actions w-full flex min-w-0 items-center gap-1">
        {referenceControl}
        {toolsControl}
        {settingsControl}
        {modelControl}
        {submitControl}
    </div>;
    return (
        <>
            <div className="canvas-node-composer-footer" data-canvas-node-prompt-controls={mode}>
                {footerActions}
            </div>
            {needsSetup && <p role="status" className="mx-2.5 my-2 text-xs" style={{ color: "var(--status-warning)" }}>
                {setupMessage}。请选择已连接的模型，或
                <button type="button" className="underline" onClick={() => navigateToSettings({ section: "channels", continueCreation: true })}>配置渠道和 API</button>
            </p>}
            {nativeAction?.statusLine}
            {!nativeAction && apiAdjustment && <p role="status" className="canvas-native-settings-note">{apiAdjustment}</p>}
            {native.recoverPrevious}
            {tools}
        </>
    );
}

function nativeToApiSettings(config: AiConfig, model: string, mode: "image" | "video", requested: CanvasCreationSettings) {
    const resolved = resolveModelGenerationDefaults(config, model, mode, {
        size: requested.ratio, quality: requested.resolution, vquality: requested.resolution,
        videoSeconds: requested.durationSeconds ? String(requested.durationSeconds) : undefined,
    });
    const patch: Partial<CanvasNodeMetadata> = {};
    if (requested.ratio) patch.size = resolved.size;
    if (mode === "video") {
        if (requested.resolution) patch.vquality = resolved.vquality;
        if (requested.durationSeconds) patch.seconds = resolved.videoSeconds;
    } else if (requested.resolution) patch.quality = resolved.quality;
    const adjustment = settingAdjustment(requested, {
        ratio: patch.size, resolution: patch.vquality ?? patch.quality,
        durationSeconds: patch.seconds ? Number(patch.seconds) : undefined,
    });
    return { patch, adjustment };
}

function imagePreferencePatch(key: keyof AiConfig, value: string) {
    if (key === "size") return { ratio: value };
    if (key === "quality") return { quality: value };
    if (key === "count") return { count: String(Number(value) || 1) };
    if (key === "transparentBackground") return { transparentBackground: value };
    return {};
}

function videoConfigPatch(key: keyof AiConfig, value: string) {
    if (key === "videoSeconds") return { seconds: value };
    if (key === "videoGenerateAudio") return { generateAudio: value };
    if (key === "videoWatermark") return { watermark: value };
    if (key === "videoDraft") return { draft: value };
    if (key === "videoReturnLastFrame") return { returnLastFrame: value };
    if (key === "videoArkPrivateAssetUpload") return { arkPrivateAssetUpload: value };
    return { [key]: value };
}

function audioConfigPatch(key: CanvasAudioSettingKey, value: string) {
    if (key === "audioVoice") return { audioVoice: value };
    if (key === "audioFormat") return { audioFormat: value };
    if (key === "audioSpeed") return { audioSpeed: value };
    if (key === "audioPitch") return { audioPitch: value };
    if (key === "audioVolume") return { audioVolume: value };
    return { audioInstructions: value };
}
