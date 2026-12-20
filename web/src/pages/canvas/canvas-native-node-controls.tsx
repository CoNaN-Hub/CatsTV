import { Button } from "antd";
import { useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { ModelIcon } from "@/components/model-picker";
import { NativeCreationElapsed } from "@/components/canvas/canvas-node-generation-progress";
import { nativeCreationStage } from "@/lib/canvas/canvas-node-task-state";
import type { ChannelModelEmptyState, ChannelModelOption } from "@/components/channel-model-menu";
import { localCatalogIssue, localCreationStatusOptions } from "@/hooks/use-local-creation-status";
import { lovartCatalogPreview } from "@/lib/lovart-catalog";
import { browserCreationCatalogDetail, creationModelBrand, disconnectedCatalogDetail, externalProviderLabel, flowTemplateProjectUrl, geminiFlowShotExplorer, localCreationChannelId, localCreationProviderIcon, localCreationProvidersByKind, localCreationModels, localCreationConnected, localCreationModelLabel } from "@/lib/creation-channels";
import { getFlowCreationSettings, type LocalCreationStatus } from "@/services/api/local-creation";
import { resourceIdFromStorageKey } from "@/services/api/resources";
import { encodeChannelModel } from "@/stores/use-config-store";
import { useCreationPreferencesStore } from "@/stores/use-creation-preferences-store";
import type { CanvasCreationSettings, CanvasNativeCreationRun, CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";
import { capturedSettings, imageAspectWarning } from "@/lib/canvas/canvas-result-settings";
import { changeImagePromptOption, imagePromptOptions } from "@/lib/canvas/image-prompt-ratio";
import { NativeSettingsButton } from "./canvas-native-generation-settings";
import { NativeGenerationCost } from "./native-generation-cost";
import { nodeMediaSettings, settingsForNativeModel, useNativeModelSettings } from "./use-native-model-settings";
import { type CanvasNativeNodeRequest, type useCanvasNativeNodeGeneration } from "./use-canvas-native-node-generation";
import "./canvas-native-node-controls.css";

type Provider = CanvasNativeNodeRequest["provider"];
type Kind = CanvasNativeNodeRequest["kind"];

function channelName(provider: Provider, kind: Kind) {
    return provider === "google-flow" && kind === "audio" ? "Flow Music" : externalProviderLabel[provider];
}

function modelOption(provider: Provider, kind: Kind, model?: string, status?: LocalCreationStatus): ChannelModelOption {
    const channelId = localCreationChannelId(provider);
    const browser = provider === "google-flow" || provider === "gemini-web";
    return {
        channelId, channelLabel: channelName(provider, kind),
        value: encodeChannelModel(channelId, model || "@default"),
        label: model ? localCreationModelLabel(model, status) : browser ? "网页当前模型" : "渠道默认模型",
        icon: <ModelIcon icon={model && (provider === "lovart" || provider === "libtv")
            ? creationModelBrand(model) || localCreationProviderIcon[provider] : localCreationProviderIcon[provider]} />,
    };
}

function completedSettings(run: CanvasNativeCreationRun | undefined, id: string | undefined): CanvasCreationSettings | undefined {
    if (!run || run.id !== id || run.state !== "completed") return undefined;
    return capturedSettings(run);
}

export function useCanvasNativeNodeControls({
    node, kind, prompt, editorPrompt, onPromptChange, blocked, linkedImageId, linkedResourceId, firstFrame, busy, generation, canvasId, onConfigChange, onOpenProviderSettings,
}: {
    node: CanvasNodeData;
    kind: Kind;
    prompt: string;
    editorPrompt: string;
    onPromptChange: (prompt: string) => void;
    blocked: boolean;
    linkedImageId?: string;
    linkedResourceId?: string;
    firstFrame?: CanvasCreationSettings["firstFrame"];
    busy: boolean;
    generation?: ReturnType<typeof useCanvasNativeNodeGeneration>;
    canvasId: string;
    onConfigChange: (id: string, patch: Partial<CanvasNodeMetadata>) => void;
    onOpenProviderSettings?: (provider: Provider) => void;
}) {
    const [recovering, setRecovering] = useState(false);
    const [resuming, setResuming] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const visibility = useCreationPreferencesStore(state => state.preferences.modelChannels);
    const run = node.metadata?.nativeCreation;
    const source = node.metadata?.externalCreation;
    const draft = node.metadata?.creationModelSelection;
    const original = Boolean(source?.runId && (kind === "text" || node.metadata?.resultOrigin !== "derived"));
    const previous = original && source ? source.settings ?? completedSettings(run, source.runId) ?? {} : undefined;
    const stopped = run?.state === "failed" || run?.state === "interrupted";
    const pending = run && run.state !== "completed" && (run.state !== "interrupted" || run.canRetrieve);
    const keepPendingRoute = pending && (busy || run.state === "awaiting_confirmation" || run.needsConfirmation);
    const available = generation?.enabled ? localCreationProvidersByKind[kind] : [];
    const pickedProvider = keepPendingRoute ? run.provider : draft !== undefined ? draft?.provider : pending ? run.provider : original ? source?.provider : undefined;
    const provider = pickedProvider && available.includes(pickedProvider) ? pickedProvider : undefined;
    const results = useQueries({
        queries: available.map(item => localCreationStatusOptions(item, item === provider || menuOpen, menuOpen)),
    });
    const status = provider ? results[available.indexOf(provider)] : undefined;
    const connected = provider && !status?.isError && localCreationConnected(status?.data, provider, kind);
    const replay = Boolean(provider && original && provider === source?.provider && draft === undefined && !keepPendingRoute);
    const flowProject = Boolean(replay && provider === "google-flow" && (kind === "video" || kind === "image"));
    const readOriginal = Boolean(flowProject && !previous?.model && canvasId && source?.runId);
    const restored = useQuery({
        queryKey: ["flow-creation-settings", canvasId, source?.runId],
        queryFn: ({ signal }) => getFlowCreationSettings(canvasId, source!.runId!, signal),
        enabled: readOriginal && Boolean(status?.data?.flowSettings),
        staleTime: Infinity,
        retry: false,
    });
    const pendingSettings = pending ? capturedSettings(run) : undefined;
    const settings = (keepPendingRoute ? pendingSettings : draft?.settings ?? (replay ? restored.data ?? previous : pendingSettings)) ?? {};
    // The editable prompt can differ from both upstream references and a running job.
    const aspect = imagePromptOptions(keepPendingRoute ? undefined : status?.data, kind, settings.model, editorPrompt);
    const flowTemplate = provider === "gemini-web" && kind === "image" && settings.model === geminiFlowShotExplorer;
    const referenceNodeId = flowTemplate ? linkedImageId ?? (resourceIdFromStorageKey(node.metadata?.storageKey) ? node.id : undefined) : undefined;
    const templateProject = replay && flowTemplate ? flowTemplateProjectUrl(settings) : undefined;
    const templateSize = templateProject && node.metadata?.naturalWidth && node.metadata.naturalHeight
        ? `${node.metadata.naturalWidth} × ${node.metadata.naturalHeight} 像素` : undefined;
    const options: ChannelModelOption[] = [];
    const emptyChannels: Record<string, ChannelModelEmptyState> = {};
    const selectActions = new Map<string, () => void>();
    for (const [index, item] of available.entries()) {
        const query = results[index];
        const channelId = localCreationChannelId(item);
        const preview = menuOpen && item === "lovart" ? lovartCatalogPreview(query, kind) : undefined;
        const catalog = preview ?? query.data;
        const ready = !query.isError && localCreationConnected(catalog, item, kind);
        const browser = item === "google-flow" || item === "gemini-web";
        const models = [...new Set(localCreationModels(catalog, kind))];
        const issue = preview?.detail ?? (query.isError ? "暂时无法检测渠道，请重新检测。" :
            !ready && models.length ? disconnectedCatalogDetail(item, catalog) :
            !browser && !models.length ? localCatalogIssue(item, query) : undefined);
        const showCatalog = (browser || issue) && !visibility?.hideUnconfigured;
        if (item !== provider && ((!ready && !showCatalog) || visibility?.hiddenChannelIds.includes(channelId))) continue;
        const label = channelName(item, kind);
        const legacyWeb = browser && !query.data?.catalogReady && !models.length &&
            (query.data?.automaticTabs || (item === "google-flow" ? !query.data?.flowSettings : kind !== "text"));
        // Google Flow's image/video catalog can arrive before Flow Music has opened.
        const musicDefault = item === "google-flow" && kind === "audio" && !models.length;
        const choices = ready && (legacyWeb || musicDefault) ? [undefined] : models;
        if (choices.length) {
            for (const model of choices) {
                const option = modelOption(item, kind, model, catalog);
                options.push({ ...option, disabledReason: ready ? undefined : issue ?? "请先连接官方账号" });
                if (ready) selectActions.set(option.value, () => onConfigChange(node.id, {
                    creationModelSelection: { provider: item,
                        settings: settingsForNativeModel(item, kind, model, provider ? settings : nodeMediaSettings(kind, node.metadata), provider) },
                }));
            }
        }
        if ((!ready || !choices.length) && (item === provider || showCatalog || (ready && issue) || visibility?.hideEmpty === false)) {
            emptyChannels[channelId] = {
                label,
                detail: issue ?? (query.isError && !query.data ? "暂时无法检测渠道。" :
                    browser && (!ready || !query.data?.catalogReady || kind === "audio") ? browserCreationCatalogDetail(item, kind, query.data) :
                    !query.isFetched ? "正在检测渠道…" : ready ? "官方渠道未返回该类型的可调用模型。" :
                    query.data?.detail || "请先连接渠道。"),
                action: `打开 ${label} 设置`,
                onAction: () => onOpenProviderSettings?.(item),
            };
        }
    }

    const storedFirstFrame = settings.firstFrame;
    const acceptsFirstFrame = provider === "lovart" && kind === "video";
    const audioTools = (settings.model && status?.data?.audioTools?.[settings.model]) || [];
    const acceptsImage = kind === "video" ? provider === "pippit"
        : kind === "image" && status?.data?.referenceImageModels?.includes(settings.model ?? "");
    const referenceResource = acceptsImage ? linkedResourceId : undefined;
    const control = useNativeModelSettings({
        provider, kind, settings, flags: aspect, hasFirstFrame: acceptsFirstFrame && Boolean(firstFrame || storedFirstFrame),
        hasImageReference: Boolean(referenceResource),
        enabled: Boolean(connected && !keepPendingRoute),
        allowVoice: provider === "libtv" && kind === "audio" && (!audioTools.length || audioTools.includes("speech")),
        onPromptOptionChange: (key, value) => onPromptChange(changeImagePromptOption(editorPrompt, key, value)),
        onChange: next => { if (provider) onConfigChange(node.id, { creationModelSelection: { provider, settings: next } }); },
    });
    const { ratio } = control.settings;
    const needsVoice = control.voiceInput && audioTools.includes("speech") && !audioTools.includes("music");
    const linkedImageRole = referenceResource || (flowTemplate && linkedImageId) ? "reference" as const
        : acceptsFirstFrame && firstFrame ? "first_frame" as const : undefined;
    const pippitMissing = provider === "pippit" && (!settings.model || !localCreationModels(status?.data, kind).includes(settings.model));
    const referenceBlocked = blocked && !referenceResource && !(acceptsFirstFrame && firstFrame) && !(flowTemplate && linkedImageId);
    const waitingForFlow = flowProject && (!status?.data?.flowSettings || (readOriginal && !restored.data));
    const resumable = Boolean(run && run.provider === provider && (run.needsConfirmation || (stopped && (
        run.canRetrieve ||
        (run.kind === "video" && run.provider === "gemini-web" && status?.data?.geminiVideoRecovery) ||
        (run.kind === "video" && run.provider === "google-flow" && status?.data?.flowRecovery)
    ))));
    // Checking an existing local receipt must stay possible while the model
    // directory is offline or the node is locked against new submissions.
    const resume = () => {
        if (!run || !generation?.enabled || resuming) return;
        setResuming(true);
        void generation.resume(node.id, run, Boolean(connected && run.provider === provider && run.request)).finally(() => setResuming(false));
    };
    const approval = run && run.provider === provider && run.state === "awaiting_confirmation" && !run.needsConfirmation ? (
        run.confirmationCredits === undefined ? <Button size="small" loading={resuming} onClick={resume}>刷新 Lovart 费用</Button> :
            <Button size="small" type="primary" disabled={!connected} onClick={() => void generation?.confirm(node.id, run)}>
                确认预计 {run.confirmationCredits} 积分
            </Button>
    ) : undefined;
    const submitDisabled = Boolean(!generation || busy || referenceBlocked || !prompt.trim() || !connected || waitingForFlow || control.error || control.loading ||
        (provider === "pippit" && (pippitMissing || control.unavailable)) || (flowTemplate && !referenceNodeId) || (needsVoice && !settings.voice?.trim()) || (provider === "libtv" && !settings.model));
    const submit = () => {
        if (!provider || !generation || submitDisabled) return false;
        void generation.submit(node.id, {
            ...control.settings, provider, kind, request: { prompt: prompt.trim() },
            modelLabel: settings.model ? localCreationModelLabel(settings.model, status?.data) : undefined,
            referenceNodeId, referenceResourceId: referenceResource, flowProjectUrl: undefined,
            firstFrame: acceptsFirstFrame ? firstFrame ?? storedFirstFrame : undefined,
        });
        return true;
    };
    const aspectWarning = imageAspectWarning(node);
    const details = aspect.ratio && replay && settings.ratio && settings.ratio !== ratio
        ? `原图 ${settings.ratio} · 下次 ${ratio}`
        : aspect.ratio ? control.summary.replace(aspect.ratio, `${ratio}（提示词）`) : control.summary;
    const statusLine = provider ? <section className="canvas-native-node-original" aria-label={replay ? "原生成设置" : "渠道状态"}>
        <NativeGenerationCost provider={provider} kind={kind} settings={control.settings} run={run} canvasId={canvasId} status={status?.data} checkingChannel={status?.isLoading}
            control={control} hasReference={Boolean(linkedImageRole || referenceBlocked)} invalid={Boolean(status?.isError || pippitMissing || waitingForFlow)} />
        {!keepPendingRoute && control.adjustment && <p role="status">{control.adjustment}</p>}
        {control.error && <p role="alert">{control.error}</p>}
        {control.unavailable && <p role="status">未读到模型规格。<button type="button" onClick={control.refresh}>重新读取</button></p>}
        {(replay || details || (acceptsFirstFrame && (firstFrame || storedFirstFrame))) && <div className="canvas-native-node-source">
            <strong>{channelName(provider, kind)}</strong>
            {replay && <span>{(settings.model && localCreationModelLabel(settings.model, status?.data)) || (waitingForFlow ? (restored.isFetching ? "正在读取原模型" : "原模型待同步") : "渠道默认模型")}</span>}
            {details && <span title={control.summary} className="truncate">{details}</span>}
            {templateSize && <span>{templateSize}</span>}
            {templateProject && generation && source?.runId && !source.anglesSaved &&
                <Button size="small" loading={recovering} disabled={busy} onClick={() => {
                    setRecovering(true);
                    void generation.recoverAngles(node.id, source.runId!).finally(() => setRecovering(false));
                }}>补取已有角度</Button>}
            {templateProject && <a href={templateProject} target="_blank" rel="noreferrer">打开 Flow 项目</a>}
            {acceptsFirstFrame && (firstFrame || storedFirstFrame) && <span>已关联 Lovart 首帧</span>}
        </div>}
        {!generation && <p role="status">当前画布无法提交任务，请检查编辑权限。</p>}
        {status?.isError && <p role="alert">读取渠道状态失败。<button type="button" onClick={() => void status.refetch()}>重试</button></p>}
        {!connected && status?.isSuccess && <p role="status">
            {emptyChannels[localCreationChannelId(provider)]?.detail}
            {onOpenProviderSettings ? <button type="button" onClick={() => onOpenProviderSettings(provider)}>连接 {channelName(provider, kind)}</button>
                : <>请在设置中连接 {channelName(provider, kind)}。</>}
        </p>}
        {provider === "libtv" && connected && !settings.model && <p role="status">请先选择生成模型。</p>}
        {flowProject && connected && status?.isSuccess && !status.data.flowSettings && <p role="status">请重新加载 0.1.6 或更新版本的浏览器桥接，以沿用 Flow 原始设置。</p>}
        {readOriginal && restored.isError && <p role="status">无法读到原始设置。请绑定原 Flow 项目后<button type="button" onClick={() => void restored.refetch()}>重试读取</button>。</p>}
        {needsVoice && !settings.voice?.trim() && <p role="status">请在生成参数中填写 LibTV 官方音色 ID。</p>}
        {aspectWarning && <p role="status">{aspectWarning}</p>}
        {referenceResource && <p>已关联上游参考图片。</p>}
        {pippitMissing && connected && !status?.isFetching && <p role="alert">未找到当前小云雀模型，请重新选择。</p>}
        {flowTemplate && <p>{linkedImageId ? "已关联上游参考图片。" : referenceNodeId ? "下次生成将以当前节点图片为参考。" : "请先在此节点保存一张参考图片。"}</p>}
        {referenceBlocked && <p role="status">{status?.isLoading ? "正在检查参考图支持…" : "该模型无法接收当前引用。请调整引用或切换模型。"}</p>}
        {run?.provider === provider && run.detail && <p role={run.state === "failed" || run.needsConfirmation ? "alert" : "status"}>{run.detail}</p>}
        {run?.provider === provider && !run.detail && run.state !== "completed" && <p role="status">
            {nativeCreationStage(run)}<NativeCreationElapsed run={run} />
        </p>}
    </section> : undefined;
    return {
        options, emptyChannels, hasNativeProviders: available.length > 0, setMenuOpen,
        active: provider ? modelOption(provider, kind, settings.model, status?.data) : undefined,
        selectModel: (id: string) => {
            const action = selectActions.get(id);
            if (!action) return false;
            action();
            return true;
        },
        recoverPrevious: stopped && run.canRetrieve && run.provider !== provider && generation?.enabled
            ? <Button size="small" loading={resuming} onClick={resume}>继续取回 {channelName(run.provider, kind)} 原任务</Button> : null,
        configLocked: Boolean(busy || keepPendingRoute),
        action: provider ? {
            linkedImageRole,
            requestedSettings: settings,
            label: replay ? "重新生成" : "生成",
            disabled: submitDisabled,
            submit,
            statusLine,
            settingsControl: connected || keepPendingRoute ? <NativeSettingsButton control={control} locked={Boolean(keepPendingRoute)} /> : null,
            overrideSubmit: approval ?? (resumable ? <Button size="small" loading={resuming}
                disabled={!generation?.enabled} onClick={resume}>
                {run?.request && connected ? "核对并重试原请求" : "继续取回原任务"}
            </Button> : undefined),
        } : undefined,
    };
}
