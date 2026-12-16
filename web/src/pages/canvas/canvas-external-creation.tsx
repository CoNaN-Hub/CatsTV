import { Button, Checkbox, Input, Tabs } from "antd";
import { useEffect, useRef, useState } from "react";
import { AppModal } from "@/components/ui/product/app-modal";
import { createClientId } from "@/lib/client-id";
import { scopedLocalStorage } from "@/lib/user-scope";
import { ApiError } from "@/services/api/request";
import {
    confirmLocalCreation, stopLocalCreation, getLocalCreation, retrieveLocalCreation, submitLocalCreation,
    type LocalCreationJob, type LocalCreationKind, type LocalCreationOptions, type LocalCreationProvider,
} from "@/services/api/local-creation";
import type { CanvasWebProvider } from "./canvas-web-provider-handoff";
import type { CanvasCreationSettings } from "@/types/canvas";
import { localCreationConnected, localCreationModelLabel, localCreationModels, externalProviderLabel, flowTemplateProjectUrl, geminiFlowShotExplorer, isLocalMediaCLI, type ExternalCreationProvider } from "@/lib/creation-channels";
import { useLocalCreationStatus } from "@/hooks/use-local-creation-status";
import { ChannelModelOptions } from "./canvas-native-generation-settings";
import { CanvasDreaminaGenerationOptions } from "./canvas-dreamina-generation-options";
import "./canvas-external-creation.css";

export type { ExternalCreationProvider } from "@/lib/creation-channels";
const providers = Object.keys(externalProviderLabel) as ExternalCreationProvider[];
const kinds = { antigravity: ["text"], codex: ["text", "image"], dreamina: ["image", "video"], lovart: ["image", "video"], libtv: ["image", "video", "audio"],
    "google-flow": ["video", "image", "audio"], "gemini-web": ["text", "image", "video"] } as const;
const kindLabel = { text: "文字", image: "图片", video: "视频", audio: "音频" };
const pending = (job?: LocalCreationJob) => job?.state === "pending" || job?.state === "running";

export type CanvasCreationTarget = { id: string; kind: "image" | "video"; title: string; lovartFirstFrame?: CanvasCreationSettings["firstFrame"]; hasReferenceImage?: boolean };

export type CanvasCreationContext = {
    canvasId: string;
    canvasTitle: string;
    sessionId: string;
    prompt: string;
    onImportFiles: (files: File[], provider: CanvasWebProvider) => Promise<void>;
    onImportText: (value: string, provider: ExternalCreationProvider, jobId?: string, generationPrompt?: string, settings?: CanvasCreationSettings) => Promise<void>;
    onImportResult: (id: string, provider: LocalCreationProvider, jobId: string, generationPrompt?: string, settings?: CanvasCreationSettings, angleIds?: string[]) => Promise<void>;
    onAutoDeliverJob: (jobId: string) => void;
    isDelivered?: (jobId: string) => boolean;
    target?: CanvasCreationTarget;
    onSubmitToNode?: (nodeId: string, jobId: string, provider: LocalCreationProvider, request: LocalCreationOptions) => Promise<boolean>;
    onOpenProviderSettings?: (provider: LocalCreationProvider) => void;
};

type Props = CanvasCreationContext & { initialProvider?: ExternalCreationProvider; onClose: () => void };

export function CanvasExternalCreationPane({ provider, ...props }: CanvasCreationContext & { provider: ExternalCreationProvider; embedded?: boolean }) {
    return <LocalCreationPane {...props} provider={provider} />;
}

export function CanvasExternalCreation(props: Props) {
    const [provider, setProvider] = useState<ExternalCreationProvider>(props.initialProvider || "codex");
    return <AppModal open title="外部渠道" width="min(650px, calc(100vw - 24px))" footer={null} onCancel={props.onClose}>
        <Tabs activeKey={provider} onChange={key => setProvider(key as ExternalCreationProvider)}
            items={providers.map(key => ({ key, label: externalProviderLabel[key] }))} />
        <CanvasExternalCreationPane key={provider} {...props} provider={provider} />
    </AppModal>;
}

type Options = Omit<LocalCreationOptions, "prompt">;

function readOptions(key: string, provider: LocalCreationProvider, preferredKind?: LocalCreationKind): Options {
    try {
        const stored = JSON.parse(scopedLocalStorage.getItem(key) || "{}") as Partial<Options>;
        if (stored.kind && (kinds[provider] as readonly string[]).includes(stored.kind)) return stored as Options;
    } catch { /* A new session starts with the provider defaults. */ }
    return { kind: preferredKind || kinds[provider][0] };
}

function LocalCreationPane({ canvasId, canvasTitle, sessionId, provider, prompt, onImportText, onImportResult, onAutoDeliverJob, isDelivered, target, onSubmitToNode, onOpenProviderSettings, embedded }: CanvasCreationContext & { provider: LocalCreationProvider; embedded?: boolean }) {
    const browser = provider === "google-flow" || provider === "gemini-web";
    const cli = isLocalMediaCLI(provider);
    const autoDeliver = browser || cli;
    const key = `local-creation:${canvasId}:${sessionId}:${provider}`;
    const [options, setOptions] = useState(() => cli && target ? readOptions(`${key}:options:${target.kind}`, provider, target.kind) : readOptions(`${key}:options`, provider));
    const [draft, setDraft] = useState(prompt);
    const statusQuery = useLocalCreationStatus(provider);
    const status = statusQuery.data;
    const flowAudio = provider === "google-flow" && options.kind === "audio";
    const connected = localCreationConnected(status, provider, options.kind);
    const generalRecovery = flowAudio ? status?.audioRecovery : provider === "google-flow" && options.kind === "video" ? status?.flowRecovery :
        provider === "gemini-web" && options.kind === "video" ? status?.geminiVideoRecovery : Boolean(status?.mediaRecovery &&
        ((provider === "google-flow" && options.kind === "image") || (provider === "gemini-web" && options.kind === "text")));
    const checking = statusQuery.isFetching;
    const [job, setJob] = useState<LocalCreationJob>();
    const [jobId, setJobId] = useState(() => scopedLocalStorage.getItem(`${key}:job`) || "");
    const [jobTarget, setJobTarget] = useState(() => scopedLocalStorage.getItem(`${key}:target`) || "");
    const [createNewNode, setCreateNewNode] = useState(false);
    const [includeFirstFrame, setIncludeFirstFrame] = useState(true);
    const [existingVideo, setExistingVideo] = useState(() => scopedLocalStorage.getItem(`${key}:existing-video`) === "true");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [importing, setImporting] = useState(false);
    const [imported, setImported] = useState(false);
    const [submitRetry, setSubmitRetry] = useState(false);
    const [polling, setPolling] = useState(true);
    const models = localCreationModels(status, options.kind);
    const selectedModel = options.model && models?.includes(options.model) ? options.model : provider === "libtv" ? models?.[0] || "" : "";
    const flowTemplate = provider === "gemini-web" && options.kind === "image" && selectedModel === geminiFlowShotExplorer;
    const referenceNodeId = flowTemplate && target?.hasReferenceImage ? target.id : undefined;
    const canRecover = flowTemplate ? status?.mediaRecovery && job?.state === "failed" && job.settings?.model === geminiFlowShotExplorer : generalRecovery;
    const templateProject = flowTemplateProjectUrl(job?.settings);
    const canTarget = cli && onSubmitToNode && target?.kind === options.kind;
    const firstFrame = provider === "lovart" && options.kind === "video" ? target?.lovartFirstFrame : undefined;
    const awaiting = job?.state === "awaiting_confirmation";
    const selectKind = (kind: LocalCreationKind) => {
        const optionsKey = `${key}:options:${kind}`;
        const remembered = readOptions(optionsKey, provider);
        const next = remembered.kind === kind ? remembered : { kind };
        setOptions(next);
        scopedLocalStorage.setItem(`${key}:options`, JSON.stringify(next));
    };
    const admission = useRef(false);
    const resultImport = useRef(false);
    const persistOptions = (next: Options) => {
        setOptions(next);
        scopedLocalStorage.setItem(`${key}:options`, JSON.stringify(next));
        scopedLocalStorage.setItem(`${key}:options:${next.kind}`, JSON.stringify(next));
    };

    useEffect(() => {
        if (!jobId || !polling || busy || (job && job.id === jobId && !pending(job))) return;
        const controller = new AbortController();
        const read = async () => {
            try {
                const next = await getLocalCreation(canvasId, jobId, controller.signal);
                if (controller.signal.aborted) return;
                setJob(next);
                setError("");
                if (next.state === "pending" && !autoDeliver && !jobTarget) {
                    await retrieveLocalCreation(canvasId, jobId);
                }
            } catch (failure) {
                if (controller.signal.aborted) return;
                if (!jobTarget && failure instanceof ApiError && failure.status === 404) {
                    setSubmitRetry(true);
                }
                setPolling(false);
                setError(jobTarget ? "暂时无法读取原任务。请回原节点核对任务状态。" : "暂时无法读取原任务。可以刷新状态或重试同一次提交。");
            }
        };
        const timer = window.setTimeout(() => void read(), job ? 4000 : 0);
        return () => { controller.abort(); window.clearTimeout(timer); };
    }, [autoDeliver, busy, canvasId, job, jobId, jobTarget, polling]);

    const submit = async (retrieveExisting = false) => {
        if (admission.current || !connected || !draft.trim() || awaiting || (flowTemplate && !referenceNodeId) ||
            (provider === "libtv" && !selectedModel) || (retrieveExisting && !canRecover)) return;
        admission.current = true;
        const id = submitRetry && jobId ? jobId : createClientId();
        const destination = canTarget && !createNewNode && !retrieveExisting && !submitRetry ? target.id : "";
        scopedLocalStorage.setItem(`${key}:job`, id);
        scopedLocalStorage.setItem(`${key}:target`, destination);
        scopedLocalStorage.setItem(`${key}:existing-video`, String(retrieveExisting));
        setJobId(id);
        setJobTarget(destination);
        setExistingVideo(retrieveExisting);
        setBusy(true);
        setError("");
        try {
            const request = retrieveExisting ? { kind: options.kind, ...(options.kind === "video" && provider === "google-flow" ? { existingVideo: true } : { existingMedia: true }),
                ...(flowTemplate ? { model: selectedModel, referenceNodeId } : {}), prompt: draft } : {
                ...options, model: selectedModel || undefined, ratio: provider === "gemini-web" ? undefined : options.ratio, prompt: draft,
                firstFrame: includeFirstFrame ? firstFrame : undefined,
                referenceNodeId,
            };
            if (destination && onSubmitToNode) {
                if (!await onSubmitToNode(destination, id, provider, request)) {
                    scopedLocalStorage.removeItem(`${key}:job`);
                    scopedLocalStorage.removeItem(`${key}:target`);
                    setJobId("");
                    setJobTarget("");
                    setError("原节点暂时无法提交。请检查节点是否锁定或正在生成。");
                    return;
                }
                setJob(undefined);
            } else {
                setJob(await submitLocalCreation(canvasId, provider, id, request));
                if (autoDeliver) onAutoDeliverJob(id);
            }
            setImported(false);
            setSubmitRetry(false);
            setPolling(true);
        } catch {
            setPolling(false);
            setSubmitRetry(!destination);
            setError(destination ? "提交结果暂未确认。请回原节点核对任务状态。" : "提交结果暂未确认，请先刷新状态。重试会沿用本次提交编号。");
        } finally {
            admission.current = false;
            setBusy(false);
        }
    };

    const resume = async () => {
        if (admission.current || !jobId) return;
        admission.current = true;
        setBusy(true);
        setError("");
        try {
            const found = await getLocalCreation(canvasId, jobId);
            const canResume = (found.state === "failed" && (found.providerJobId || found.canRetryMedia)) ||
                (found.state === "awaiting_confirmation" && found.providerJobId);
            const next = !jobTarget && canResume ? await retrieveLocalCreation(canvasId, jobId) : found;
            setJob(next);
            if (autoDeliver && !jobTarget) onAutoDeliverJob(jobId);
            setSubmitRetry(false);
            setPolling(true);
        } catch (failure) {
            setSubmitRetry(!jobTarget && failure instanceof ApiError && failure.status === 404);
            setError("暂时无法查到原任务，请稍后再试。");
        } finally {
            admission.current = false;
            setBusy(false);
        }
    };

    const confirm = async () => {
        if (!job || !awaiting || job.confirmationCredits === undefined || admission.current) return;
        admission.current = true;
        setBusy(true);
        setError("");
        try {
            setJob(await confirmLocalCreation(canvasId, job.id, job.confirmationCredits));
            if (!jobTarget) onAutoDeliverJob(job.id);
            setPolling(true);
        } catch {
            setError("暂时无法确认费用，请刷新任务状态后再试。");
        } finally {
            admission.current = false;
            setBusy(false);
        }
    };

    const importResult = async () => {
        if (!job || resultImport.current) return;
        resultImport.current = true;
        setImporting(true);
        setError("");
        try {
            if (job.resourceId) await onImportResult(job.resourceId, provider, job.id, job.prompt, job.settings, job.angleIds);
            else if (job.text) await onImportText(job.text, provider, job.id, job.prompt, job.settings);
            setImported(true);
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : "导入失败，请重试。");
        } finally {
            resultImport.current = false;
            setImporting(false);
        }
    };

    return <div className="canvas-external-creation">
        {!embedded && <div className="canvas-external-status">
            <div><strong>{externalProviderLabel[provider]}</strong>
                <p role="status">{checking ? "正在检测本机渠道…" : flowAudio ? (connected ? "Flow Music 已连接。" : "请在浏览器扩展中允许自动打开 Flow Music，并确认 Chrome 已登录。") : status?.detail || "请在官方工具完成登录。"}</p>
            </div>
            <Button loading={checking} onClick={() => void statusQuery.refetch()}>检测连接</Button>
            {!checking && !connected && onOpenProviderSettings && <Button onClick={() => onOpenProviderSettings(provider)}>连接渠道</Button>}
        </div>}
        <label>提示词<Input.TextArea aria-label="渠道提示词" value={draft} rows={4} maxLength={5000}
            disabled={busy || pending(job) || awaiting} onChange={event => setDraft(event.target.value)} /></label>
        <fieldset className="canvas-external-options" disabled={busy || pending(job) || awaiting}>
            <label>结果类型<select value={options.kind} onChange={event => selectKind(event.target.value as LocalCreationKind)}>
                {kinds[provider].map(kind => <option key={kind} value={kind}>{kindLabel[kind]}</option>)}
            </select></label>
            {Boolean(models?.length) &&
                <label>模型<select value={selectedModel} onChange={event => persistOptions({ ...options, model: event.target.value, modelParams: undefined, ratio: undefined, resolution: undefined, durationSeconds: undefined })}>
                    {provider !== "libtv" && <option value="">渠道默认模型</option>}{models.map(model => <option key={model} value={model}>{localCreationModelLabel(model, status)}</option>)}
                </select></label>}
            {provider === "libtv" && options.kind === "audio" && <label>音色 ID<input aria-label="LibTV 音色 ID" maxLength={128}
                value={options.voice ?? ""} onChange={event => persistOptions({ ...options, voice: event.target.value })} /></label>}
            {firstFrame && <Checkbox checked={includeFirstFrame} onChange={event => setIncludeFirstFrame(event.target.checked)}>
                使用「{target?.title}」作首帧
            </Checkbox>}
            {flowTemplate && <p>{referenceNodeId ? `参考图 · ${target?.title}` : "请先在画布中选中一张已保存的参考图片。"}</p>}
            {(provider === "lovart" || provider === "libtv") && (options.kind === "video" || options.kind === "image") &&
                <ChannelModelOptions kind={options.kind} provider={provider} settings={{ ...options, model: selectedModel }}
                    onChange={value => persistOptions({ ...options, ...value })} />}
            {provider === "dreamina" && (options.kind === "image" || options.kind === "video") &&
                <CanvasDreaminaGenerationOptions kind={options.kind} settings={{ ...options, model: selectedModel }} onChange={value => persistOptions({ ...options, ...value })} />}
            {options.kind !== "text" && (provider === "codex" || (provider === "google-flow" && options.kind === "video")) && (
                <label>画幅<select value={options.ratio || ""} onChange={event => persistOptions({ ...options, ratio: event.target.value })}>
                    <option value="">渠道默认</option>{(browser ? ["16:9", "9:16"] : ["1:1", "16:9", "9:16"]).map(value => <option key={value}>{value}</option>)}
                </select></label>
            )}
            {canTarget && <label>回填到<select value={createNewNode ? "new" : "target"} onChange={event => setCreateNewNode(event.target.value === "new")}>
                <option value="target">原节点 · {target.title}</option><option value="new">新建结果节点</option>
            </select></label>}
        </fieldset>
        <div className="canvas-external-actions">
            <Button type="primary" onClick={() => void submit(submitRetry && existingVideo)} loading={busy}
                disabled={!connected || !draft.trim() || pending(job) || awaiting || (flowTemplate && !referenceNodeId) ||
                    (provider === "libtv" && !selectedModel) || Boolean(jobId && !job && !submitRetry) || Boolean(submitRetry && existingVideo && !canRecover)}>
                {submitRetry ? (existingVideo ? "重试取回已有结果" : "重试本次提交") : "提交到渠道"}
            </Button>
            {canRecover && !submitRetry &&
                <Button disabled={busy || pending(job) || !draft.trim()} onClick={() => void submit(true)}>取回已有{kindLabel[options.kind]}</Button>}
            {jobId && <Button loading={busy} onClick={() => void resume()}>刷新任务状态</Button>}
            {awaiting && job?.confirmationCredits !== undefined && <Button type="primary" loading={busy} onClick={() => void confirm()}>
                确认预计 {job.confirmationCredits} 积分
            </Button>}
        </div>
        {job && <section className="canvas-external-result">
            <strong>{job.state === "running" ? (existingVideo ? "正在取回已有结果" : "渠道正在执行")
                : job.state === "pending" ? "已受理，等待渠道交付"
                    : job.state === "completed" ? (autoDeliver ? (isDelivered?.(job.id) ? (jobTarget ? "已回填原节点" : "已添加到画布") : "结果已返回，正在同步画布") : "结果可导入")
                        : awaiting ? "Lovart 等待确认费用" : "任务需要处理"}</strong>
            {job.state === "running" && <Button onClick={() => {
                void stopLocalCreation(canvasId, job.id).then(() => setPolling(true))
                    .catch(() => setError("未能停止等待，请检查原任务状态。"));
            }}>停止本机等待</Button>}
            {job.detail && <p>{job.detail}</p>}
            {templateProject && <a href={templateProject} target="_blank" rel="noreferrer">镜头探索 · Google Flow 项目</a>}
            {job.providerJobId && <p>渠道任务编号 {job.providerJobId}</p>}
            {job.text && <pre>{job.text}</pre>}
            {!autoDeliver && job.state === "completed" && <Button onClick={() => void importResult()} disabled={imported} loading={importing}>
                {imported ? "已添加到画布" : `添加到「${canvasTitle}」`}
            </Button>}
        </section>}
        {error && <p role="alert">{error}</p>}
    </div>;
}
