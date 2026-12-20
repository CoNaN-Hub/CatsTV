import { App } from "antd";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";

import { resolveAssistantModel } from "@/lib/assistant-model";
import { runDirectorAgent, type DirectorAgentRequest, type DirectorReview } from "@/lib/canvas/director/director-visual-review";
import type { DirectorScene } from "@/types/director";
import { directorReviewSheet } from "./director-review-sheet";
import { DirectorReviewReport } from "./director-review-report";
import { localCreationChannelId } from "@/lib/creation-channels";
import { type AtelierReference, atelierModelOptions, readAtelierGeneration, submitAtelierGeneration } from "@/services/tool-generation/bridge";
import { useToolModels } from "@/services/tool-generation/tool-channels";
import { ownedResourceIdFromMediaRef } from "@/services/api/resources";
import { encodeChannelModel } from "@/stores/use-config-store";
import type { ReferenceImage } from "@/types/image";
import { DirectorPreviewComposer } from "./director-preview-composer";
import type { DirectorWorkbenchSession } from "./use-director-workbench-session";
import type { DirectorWorkbenchUi } from "./use-director-workbench-ui";

function DirectorElapsedTime() {
    const [started] = useState(Date.now);
    const [seconds, setSeconds] = useState(0);
    useEffect(() => {
        const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
        return () => window.clearInterval(timer);
    }, [started]);
    return <span className="ml-auto shrink-0 tabular-nums">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>;
}

type Props = {
    projectId?: string;
    session: DirectorWorkbenchSession;
    ui: DirectorWorkbenchUi;
    busy: boolean;
    agentRequest?: DirectorAgentRequest | null;
    onConsumeAgentRequest?: () => void;
    capture: (scene: DirectorScene, ids: string[], signal: AbortSignal, times?: readonly number[]) => Promise<Blob[]>;
    onSelectCamera: (id: string) => void;
    onAddReference: () => void;
    reference: ReferenceImage | null;
};

export function DirectorSceneAgent({ projectId, session, ui, busy, onAddReference, reference, capture, agentRequest, onConsumeAgentRequest, onSelectCamera }: Props) {
    const { message } = App.useApp();
    const [instruction, setInstruction] = useState(agentRequest?.instruction ?? "");
    const [visual, setVisual] = useState(true);
    const [dynamic, setDynamic] = useState(true);
    const [multi, setMulti] = useState(false);
    const [status, setStatus] = useState("");
    const [report, setReport] = useState<DirectorReview | null>(null);
    const [picked, setPicked] = useState(agentRequest?.model ?? "");
    const [includeImage, setIncludeImage] = useState("");
    const [running, setRunning] = useState(false);
    const [error, setError] = useState("");
    const [focused, setFocused] = useState(false);
    const request = useRef<AbortController | null>(null);
    const local = useToolModels("text", 0, focused || !!instruction || running || !!agentRequest);
    const config = ui.effectiveConfig;
    const remote = useMemo(() => atelierModelOptions(config, "text"), [config]);
    const options = [...local.models.map(m => ({ ...m, value: encodeChannelModel(localCreationChannelId(m.provider), m.rawModel) })),
        ...remote.map(m => ({ ...m, value: m.id }))];
    const preferred = picked || resolveAssistantModel(config);
    const model = preferred ? options.find(o => o.value === preferred) : !local.loading && options.length === 1 ? options[0] : undefined;
    const multiPrompt = "保留现有布景，按人物关系补齐主镜头和有区别的多机位，避免重复取景。";
    const withImage = reference && reference.id === includeImage && model?.supportsImageReference;
    const saving = useRef(busy);
    saving.current = busy;

    useEffect(() => () => { request.current?.abort(); }, []);

    const stop = () => {
        request.current?.abort();
        request.current = null;
        setRunning(false);
        setError("已停止等待，结果不会写入场景。渠道任务可能仍在运行。");
    };

    const submit = async (automatic?: DirectorAgentRequest) => {
        const source = session.draftRef.current;
        const text = automatic?.instruction ?? instruction.trim();
        if (!source || !text || busy || request.current) return;
        if (automatic && (source.id !== automatic.sceneId || model?.value !== automatic.model || !model.supportsImageReference)) {
            setError("当前助手模型不可用或不支持看图。请选择支持图片的模型再发送。");
            return;
        }
        if (!model) {
            setError(local.loading ? "正在连接模型，请稍后重试。" : options.length ? "请选择搭景模型。" : "请在设置中连接本机对话渠道或启用文本模型。");
            return;
        }
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, session.sessionRef.current.signal]);
        request.current = controller;
        setRunning(true);
        setError("");
        const toolId = "director-scene";
        const scope = { projectId, signal, toolId };
        setReport(null);
        const check = () => {
            signal.throwIfAborted();
            if (session.draftRef.current !== source || session.stagedTransaction.active() || saving.current) {
                throw new Error("场景已更改或正在导出。已保留当前场景，请重新发送。");
            }
        };
        try {
            session.setPlaying(false);
            const result = await runDirectorAgent({
                source, instruction: text, selectedIds: [...ui.sceneSelection, ui.selectedObjectId || ""],
                visual: !!automatic || (visual && !!model.supportsImageReference), multi, dynamic, check, status: setStatus,
                capture: (scene, ids, times) => capture(scene, ids, signal, times),
                generate: async (prompt, frames, first) => {
                    const images: AtelierReference[] = [];
                    const highlights: string[] = [];
                    for (const frame of frames) {
                        const { file, highlight } = await directorReviewSheet(frame, signal);
                        if (highlight) highlights.push(highlight);
                        images.push({ file, name: `camera-${frame.index}.png`, mimeType: file.type });
                    }
                    check();
                    if (first && withImage) images.push({
                        resourceId: ownedResourceIdFromMediaRef(reference.storageKey, reference.url),
                        url: reference.url || reference.dataUrl, name: reference.name, mimeType: reference.type,
                    });
                    if (highlights.length) {
                        prompt += "\n采样测光：" + highlights.join("，") + "。核对脸和手是否丢失层次，区分亮窗、白墙与人物过曝。只有人物确实过亮时才考虑降低近距离补光，遵守本轮修改限制。";
                    }
                    const task = await submitAtelierGeneration({ toolId, mode: "text", prompt, model: model.id, images }, scope);
                    check();
                    const answer = await readAtelierGeneration(task.id, scope);
                    return answer.text || "";
                },
            });
            check();
            session.setPlaying(false);
            session.setPlayhead(0);
            if (result.scene !== source) session.commit(() => result.scene);
            ui.setNavigationTab("scene");
            ui.setLeftDockCollapsed(false);
            if (result.frames.length || result.scene.cameras !== source.cameras) ui.changeViewportMode("camera");
            if (result.frames.length) setReport(result);
            setInstruction("");
            setIncludeImage("");
            setMulti(false);
            setFocused(false);
            message.success(result.scene === source ? "检查完成，场景未改动。" : "已更新 3D 场景，可一次撤销本轮调整。");
        } catch (cause) {
            if (!signal.aborted) setError(cause instanceof Error ? cause.message : "搭景未完成，请重试。");
        } finally {
            if (request.current === controller) {
                request.current = null;
                if (!signal.aborted) setRunning(false);
            }
        }
    };

    const ready = !!model || !local.loading;
    const startReview = useEffectEvent((pending: DirectorAgentRequest) => {
        onConsumeAgentRequest?.();
        void submit(pending);
    });
    useEffect(() => {
        if (!agentRequest || !ready || busy) return;
        const timer = window.setTimeout(() => startReview(agentRequest), 0);
        return () => window.clearTimeout(timer);
    }, [agentRequest, ready, busy]);

    const showReport = report && report.scene.objects === session.draft?.objects &&
        report.scene.cameras === session.draft?.cameras && report.scene.lights === session.draft?.lights &&
        report.scene.background === session.draft?.background && report.scene.aspectRatio === session.draft?.aspectRatio;
    return (
        <div className="director-agent" data-canvas-no-zoom
            onFocus={e => { if (!e.target.closest(".director-review-report")) setFocused(true); }}
            onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}
        >
            {showReport && !focused && !instruction && !error && <DirectorReviewReport report={report} playhead={session.playhead} onSelectCamera={(id, time) => {
                session.setPlaying(false);
                onSelectCamera(id);
                session.setPlayhead(time);
            }}
                onClose={() => setReport(null)} activeCameraId={session.activeShot?.cameraId} />}
            {(focused || instruction || running || error) && <div className="director-agent-options">
                <div className="flex min-w-0 items-center gap-2">
                    {running && <span className="director-composer-submit-spinner shrink-0" aria-hidden />}
                    <span role="status" className="shrink-0">{running ? status : "Agent 搭景"}</span>
                    {running && <DirectorElapsedTime />}
                </div>
                <div className="flex min-w-0 items-center">
                    <select aria-label="搭景模型" disabled={running || !!agentRequest} className="min-w-0 flex-1 truncate rounded px-1 py-1"
                        value={model?.value || ""}
                        onChange={event => { setPicked(event.target.value); setIncludeImage(""); setError(""); }}
                    >
                        {!model && <option disabled value="">{local.loading ? "正在读取模型…" : options.length ? "选择对话模型" : "未连接对话模型"}</option>}
                        {options.map(o => <option key={o.id} value={o.value}>{o.label}</option>)}
                    </select>
                </div>
                {!running && <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <label className="flex items-center gap-1">
                        <input type="checkbox" checked={!!model?.supportsImageReference && visual} disabled={!model?.supportsImageReference}
                            onChange={e => setVisual(e.target.checked)} />看图检查并调整
                    </label>
                    <label className="flex items-center gap-1">
                        <input type="checkbox" checked={multi} onChange={e => {
                            setMulti(e.target.checked);
                            if (e.target.checked && !instruction.trim() && session.draft?.objects.length) setInstruction(multiPrompt);
                            else if (!e.target.checked && instruction === multiPrompt) setInstruction("");
                        }} />自动多机位
                    </label>
                    <label className="flex items-center gap-1">
                        <input type="checkbox" checked={!!model?.supportsImageReference && visual && dynamic}
                            disabled={!model?.supportsImageReference || !visual} onChange={e => setDynamic(e.target.checked)} />动态审片
                    </label>
                    <span className="text-[var(--user-ink-muted)]">{!model?.supportsImageReference ? "选择支持图片的模型可看图调度" :
                        !visual ? "只根据场景数据搭建" : dynamic ? "静态取首帧，有动画时每机位最多取 6 帧，最多 3 轮" : "仅发送各机位首帧，最多 3 轮"}</span>
                </div>}
                {reference && <label className="flex items-center gap-1">
                    <input type="checkbox" checked={Boolean(withImage)} disabled={running || !model?.supportsImageReference}
                        onChange={e => setIncludeImage(e.target.checked ? reference.id : "")} />
                    <span className="truncate">{model?.supportsImageReference ? `另附参考原图 · ${reference.name}` : "使用支持看图的模型可附上参考图"}</span>
                </label>}
                {error && <div role="alert" className="max-h-24 overflow-auto break-words">{error}</div>}
            </div>}
            <DirectorPreviewComposer intent="scene" prompt={instruction}
                onPromptChange={value => { setInstruction(value); setError(""); }}
                submitting={running} submitUnavailable={busy || !!agentRequest} onStop={stop}
                onAddReference={busy ? undefined : onAddReference} onSubmit={() => void submit()} />
        </div>
    );
}
