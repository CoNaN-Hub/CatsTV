import { Button } from "antd";
import { useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { ModelIcon } from "@/components/model-picker";
import type { ChannelModelEmptyState, ChannelModelOption } from "@/components/channel-model-menu";
import { localCreationStatusOptions } from "@/hooks/use-local-creation-status";
import { browserCreationCatalogDetail, creationModelBrand, externalProviderLabel, flowTemplateProjectUrl, geminiFlowShotExplorer, localCreationChannelId, localCreationProviderIcon, localCreationProvidersByKind, localCreationModels, localCreationConnected, localCreationModelLabel } from "@/lib/creation-channels";
import { getFlowCreationSettings, type LocalCreationStatus } from "@/services/api/local-creation";
import { resourceIdFromStorageKey } from "@/services/api/resources";
import { encodeChannelModel } from "@/stores/use-config-store";
import { useCreationPreferencesStore } from "@/stores/use-creation-preferences-store";
import type { CanvasCreationSettings, CanvasNativeCreationRun, CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";
import { capturedSettings } from "@/lib/canvas/canvas-result-settings";
import { CanvasNativeGenerationSettings, settingsForNativeModel } from "./canvas-native-generation-settings";
import { type CanvasNativeNodeRequest, type useCanvasNativeNodeGeneration } from "./use-canvas-native-node-generation";
import "./canvas-native-node-controls.css";

type Provider = CanvasNativeNodeRequest["provider"];
type Kind = CanvasNativeNodeRequest["kind"];
const states = {
    submitting: "正在提交",
    running: "渠道正在生成",
    pending: "正在等待渠道结果",
    awaiting_confirmation: "等待确认费用",
    completed: "已回填当前节点",
    failed: "生成失败",
    interrupted: "结果未回填",
};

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
    node, kind, prompt, blocked, linkedImageId, firstFrame, busy, generation, canvasId, onConfigChange, onOpenProviderSettings,
}: {
    node: CanvasNodeData;
    kind: Kind;
    prompt: string;
    blocked: boolean;
    linkedImageId?: string;
    firstFrame?: CanvasCreationSettings["firstFrame"];
    busy: boolean;
    generation?: ReturnType<typeof useCanvasNativeNodeGeneration>;
    canvasId: string;
    onConfigChange: (id: string, patch: Partial<CanvasNodeMetadata>) => void;
    onOpenProviderSettings?: (provider: Provider) => void;
}) {
    const [recovering, setRecovering] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const visibility = useCreationPreferencesStore(state => state.preferences.modelChannels);
    const run = node.metadata?.nativeCreation;
    const source = node.metadata?.externalCreation;
    const draft = node.metadata?.creationModelSelection;
    const original = Boolean(source?.runId && (kind === "text" || node.metadata?.resultOrigin !== "derived"));
    const previous = original && source ? source.settings ?? completedSettings(run, source.runId) ?? {} : undefined;
    const pending = run && run.state !== "completed" && run.state !== "interrupted";
    const keepPendingRoute = pending && (busy || run.state === "awaiting_confirmation" || run.needsConfirmation);
    const available = generation?.enabled ? localCreationProvidersByKind[kind] : [];
    const pickedProvider = keepPendingRoute ? run.provider : draft !== undefined ? draft?.provider : pending ? run.provider : original ? source?.provider : undefined;
    const provider = pickedProvider && available.includes(pickedProvider) ? pickedProvider : undefined;
    const results = useQueries({
        queries: available.map(item => localCreationStatusOptions(item, item === provider || menuOpen)),
    });
    const status = provider ? results[available.indexOf(provider)] : undefined;
    const connected = provider && localCreationConnected(status?.data, provider, kind);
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
    const settings = (keepPendingRoute ? run.request ?? run : draft?.settings ?? (replay ? restored.data ?? previous : pending ? run.request ?? run : undefined)) ?? {};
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
        const ready = localCreationConnected(query.data, item, kind);
        const browser = item === "google-flow" || item === "gemini-web";
        const models = [...new Set(localCreationModels(query.data, kind))];
        const showCatalog = (browser || (models.length && (item === "dreamina" || item === "libtv"))) && !visibility?.hideUnconfigured;
        if (item !== provider && ((!ready && !showCatalog) || visibility?.hiddenChannelIds.includes(channelId))) continue;
        const label = channelName(item, kind);
        const legacyWeb = browser && !query.data?.catalogReady && !models.length &&
            (query.data?.automaticTabs || (item === "google-flow" ? !query.data?.flowSettings : kind !== "text"));
        // Google Flow's image/video catalog can arrive before Flow Music has opened.
        const musicDefault = item === "google-flow" && kind === "audio" && !models.length;
        const choices = ready && (legacyWeb || musicDefault) ? [undefined] : models;
        if (choices.length) {
            for (const model of choices) {
                const option = modelOption(item, kind, model, query.data);
                options.push({ ...option, disabledReason: ready ? undefined : "请先连接官方账号" });
                if (ready) selectActions.set(option.value, () => onConfigChange(node.id, {
                    creationModelSelection: { provider: item,
                        settings: settingsForNativeModel(item, kind, model,
                            provider === item ? settings : {},
                            !provider && (item === "codex" || item === "google-flow") ? node.metadata : undefined,
                            !!(model && query.data?.audioTools?.[model]?.includes("speech"))) },
                }));
            }
        }
        if ((!ready || !choices.length) && (item === provider || showCatalog || visibility?.hideEmpty === false)) {
            emptyChannels[channelId] = {
                label,
                detail: query.isError && !query.data ? "暂时无法检测渠道。" :
                    browser && (!ready || !query.data?.catalogReady || kind === "audio") ? browserCreationCatalogDetail(item, kind, query.data) :
                    !query.isFetched ? "正在检测渠道…" : ready ? "官方渠道未返回该类型的可调用模型。" :
                    query.data?.detail || "请先连接渠道。",
                action: `打开 ${label} 设置`,
                onAction: () => onOpenProviderSettings?.(item),
            };
        }
    }

    const storedFirstFrame = settings.firstFrame;
    const acceptsFirstFrame = provider === "lovart" && kind === "video";
    const audioTools = (settings.model && status?.data?.audioTools?.[settings.model]) || [];
    const needsVoice = provider === "libtv" && kind === "audio" && audioTools.includes("speech") && !audioTools.includes("music");
    const referenceBlocked = blocked && !(acceptsFirstFrame && firstFrame) && !(flowTemplate && linkedImageId);
    const waitingForFlow = flowProject && (!status?.data?.flowSettings || (readOriginal && !restored.data));
    const resumable = Boolean(run && run.provider === provider && (run.needsConfirmation || (run.state === "failed" && (
        run.canRetrieve ||
        (run.kind === "video" && run.provider === "gemini-web" && status?.data?.geminiVideoRecovery) ||
        (run.kind === "video" && run.provider === "google-flow" && status?.data?.flowRecovery)
    ))));
    const resume = () => { if (run) void generation?.resume(node.id, run); };
    const approval = run && run.provider === provider && run.state === "awaiting_confirmation" && !run.needsConfirmation ? (
        run.confirmationCredits === undefined ? <Button size="small" disabled={!connected} onClick={resume}>刷新 Lovart 费用</Button> :
            <Button size="small" type="primary" disabled={!connected} onClick={() => void generation?.confirm(node.id, run)}>
                确认预计 {run.confirmationCredits} 积分
            </Button>
    ) : undefined;
    const submitDisabled = Boolean(!generation || busy || referenceBlocked || !prompt.trim() || !connected || waitingForFlow ||
        (flowTemplate && !referenceNodeId) || (needsVoice && !settings.voice?.trim()) || (provider === "libtv" && !settings.model));
    const submit = () => {
        if (!provider || !generation || submitDisabled) return false;
        void generation.submit(node.id, {
            ...settings, referenceNodeId, flowProjectUrl: undefined, provider, kind, request: { prompt: prompt.trim() },
            ...(acceptsFirstFrame ? { firstFrame: firstFrame ?? storedFirstFrame } : {}),
        });
        return true;
    };
    const patchSettings = (next: CanvasCreationSettings) => {
        if (provider) onConfigChange(node.id, { creationModelSelection: { provider, settings: next } });
    };
    const details = [
        settings.ratio, settings.resolution?.toUpperCase(), settings.durationSeconds ? `${settings.durationSeconds} 秒` : undefined,
    ].filter(Boolean).join(" · ");
    const statusLine = provider ? <section className="canvas-native-node-original" aria-label={replay ? "原生成设置" : "渠道状态"}>
        {(replay || details || (acceptsFirstFrame && (firstFrame || storedFirstFrame))) && <div className="canvas-native-node-source">
            <strong>{channelName(provider, kind)}</strong>
            {replay && <span>{(settings.model && localCreationModelLabel(settings.model, status?.data)) || (waitingForFlow ? (restored.isFetching ? "正在读取原模型" : "原模型待同步") : "渠道默认模型")}</span>}
            {details && <span>{details}</span>}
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
        {!connected && status?.isSuccess && !onOpenProviderSettings && <p role="status">请在设置中连接 {channelName(provider, kind)}。</p>}
        {provider === "libtv" && connected && !settings.model && <p role="status">请先选择生成模型。</p>}
        {!connected && status?.isSuccess && onOpenProviderSettings && <p><button type="button" onClick={() => onOpenProviderSettings?.(provider)}>连接 {channelName(provider, kind)}</button></p>}
        {flowProject && connected && status?.isSuccess && !status.data.flowSettings && <p role="status">请重新加载 0.1.6 或更新版本的浏览器桥接，以沿用 Flow 原始设置。</p>}
        {readOriginal && restored.isError && <p role="status">无法读到原始设置。请绑定原 Flow 项目后<button type="button" onClick={() => void restored.refetch()}>重试读取</button>。</p>}
        {needsVoice && !settings.voice?.trim() && <p role="status">请在生成参数中填写 LibTV 官方音色 ID。</p>}
        {flowTemplate && <p>{linkedImageId ? "已关联上游参考图片。" : referenceNodeId ? "下次生成将以当前节点图片为参考。" : "请先在此节点保存一张参考图片。"}</p>}
        {referenceBlocked && <p role="status">该模型无法接收当前引用。请调整引用或切换模型。</p>}
        {run?.provider === provider && run.detail && <p role={run.state === "failed" || run.needsConfirmation ? "alert" : "status"}>{run.detail}</p>}
        {run?.provider === provider && !run.detail && run.state !== "completed" && <p role="status">{states[run.state]}</p>}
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
        configLocked: Boolean(busy || keepPendingRoute),
        resetToApi: () => { if (provider) onConfigChange(node.id, { creationModelSelection: null }); },
        action: provider ? {
            label: replay ? "重新生成" : "生成",
            disabled: submitDisabled,
            submit,
            statusLine,
            settingsControl: <CanvasNativeGenerationSettings provider={provider} kind={kind} settings={settings}
                allowVoice={provider === "libtv" && kind === "audio" && (!audioTools.length || audioTools.includes("speech"))}
                onChange={patchSettings} />,
            overrideSubmit: approval ?? (resumable ? <Button size="small" disabled={busy || !connected} onClick={resume}>
                {run?.request ? "核对并重试原请求" : "继续取回原任务"}
            </Button> : undefined),
        } : undefined,
    };
}
