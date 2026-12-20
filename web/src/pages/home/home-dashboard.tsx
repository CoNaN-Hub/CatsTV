import { ArrowRight } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";

import { VoiceRecordingButton } from "@/components/conversation/voice-recording-button";
import { setCanvasDispatchRoute } from "@/lib/canvas/canvas-dispatch-route";
import { isEmbeddedRuntime } from "@/lib/embedded-runtime";
import type { CanvasLibrarySummary } from "@/services/api/workspace-data";
import { assistantInputDraftMode, readAssistantInputDraft, saveAssistantInputDraft } from "@/services/assistant-attachments";
import { beginLocalCanvasProject } from "@/services/local-workspace-repository";
import { useInterfaceLanguage } from "@/stores/use-interface-language";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { HomeHorizon } from "./home-horizon";
import { homeCreationKind, homeCreationPath, HomeGenerationActivity, type HomeActivity } from "./home-generation-activity";
import { folderCovers, HomeCover, HomePreview, previewPair } from "./home-preview";
import { blankCanvas, RecentCanvases } from "./recent-canvases";

function lastEdited(value: string, english: boolean) {
    const minutes = (Date.now() - Date.parse(value)) / 60_000;
    if (!Number.isFinite(minutes) || minutes < 1) return english ? "Edited just now" : "刚刚编辑过";
    if (english) {
        const relative = new Intl.RelativeTimeFormat("en-US");
        if (minutes < 60) return `Edited ${relative.format(-Math.floor(minutes), "minute")}`;
        if (minutes < 1440) return `Edited ${relative.format(-Math.floor(minutes / 60), "hour")}`;
        return `Edited ${relative.format(-Math.floor(minutes / 1440), "day")}`;
    }
    if (minutes < 60) return `${Math.floor(minutes)}分钟前改过`;
    if (minutes < 1440) return `${Math.floor(minutes / 60)}小时前改过`;
    return `${Math.floor(minutes / 1440)}天前改过`;
}

function ResumeHint({ id, title, nodes }: { id: string; title: string; nodes: CanvasNodeData[][] }) {
    const english = useInterfaceLanguage(state => state.language === "en-US");
    if (!id) return english ? <>Start with a <span>blank canvas</span></> : <>从一张<span>空白画布</span>开始创作</>;
    const photo = nodes.find(([node]) => node.type === CanvasNodeType.Image);
    const video = nodes.some(([node]) => node.type === CanvasNodeType.Video);
    const canvas = <span>{photo && <i><HomeCover id={id} sources={photo} /></i>}<b>{title}</b></span>;
    if (english) return <>Continue editing {canvas}
        {(photo || video) && <span className="catstv-home-kinds">· {photo && <span>Images</span>}{video && <span>Videos</span>}</span>}</>;
    return <>继续创作{canvas}
        {(photo || video) && <span className="catstv-home-kinds">中的{photo && <span>图片</span>}{photo && video && "和"}{video && <span>视频</span>}</span>}</>;
}

export function HomeDashboard({ projects, activity = [], loading }: { projects: CanvasLibrarySummary[]; activity?: HomeActivity[]; loading: boolean }) {
    const navigate = useNavigate();
    const english = useInterfaceLanguage(state => state.language === "en-US");
    const [selectionId, setSelectionId] = useState<string>();
    const [drafts, setDrafts] = useState<Record<string, string>>({});
    const [saving, setSaving] = useState(false);
    const [draftError, setDraftError] = useState(false);
    const pending = useRef(false);
    const gallery = useRef<HTMLDivElement>(null);
    const selected = projects.find(project => project.id === selectionId) ?? projects[0];
    const id = selected?.id ?? "";
    const selectedActivity = !isEmbeddedRuntime() && activity.find(item => item.canvasId === id);
    const selectedPath = selectedActivity ? homeCreationPath(selectedActivity) : id ? `/canvas/${encodeURIComponent(id)}` : blankCanvas;
    const title = selected?.title || (english ? "Untitled canvas" : "未命名画布");
    const nodes = useMemo(() => previewPair(selected), [selected]);
    const displayNodes = useMemo(() => {
        if (nodes.length || !selected) return nodes;
        return folderCovers(selected).filter(group => group.length);
    }, [nodes, selected]);
    const showLastCanvas = selected === projects[0] && (!selected?.title || /^未命名(画布|项目)$/.test(title));
    const label = showLastCanvas ? (english ? "your last canvas" : "上次那张画布") : title;
    const draft = drafts[id] ?? "";
    const [voicePreview, setVoicePreview] = useState<string | null>(null);
    const listening = voicePreview !== null;
    const promptRef = useRef<HTMLTextAreaElement>(null);
    useLayoutEffect(() => {
        const input = promptRef.current;
        if (voicePreview && input) input.scrollTop = input.scrollHeight;
    }, [voicePreview]);
    const updateDraft = (value: string) => {
        setDraftError(false);
        setDrafts(current => ({ ...current, [id]: value }));
    };

    async function resume() {
        if (pending.current || loading) return;
        if (!draft.trim()) return navigate(selectedPath);
        pending.current = true;
        setSaving(true);
        setDraftError(false);
        try {
            let target = id;
            if (!target) {
                const created = beginLocalCanvasProject("未命名项目");
                target = created.id;
                setDrafts(current => ({ ...current, [target]: draft }));
                setSelectionId(target);
                await created.saved;
            }
            const saved = await readAssistantInputDraft(target);
            const text = [saved?.text, draft.trim()].filter(Boolean).join("\n\n");
            await saveAssistantInputDraft(target, {
                attachments: [], skills: [], ...saved, text, agentMode: assistantInputDraftMode(saved),
            });
            const search = setCanvasDispatchRoute(new URLSearchParams(), { kind: "main" });
            navigate(`/canvas/${encodeURIComponent(target)}?${search}`);
        } catch {
            setDraftError(true);
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    const start = english ? "Start creating" : "开始创作";
    const prompt = english ? "Describe what you want to create" : "描述你想做的作品";
    const action = <>{selected ? (english ? "Continue" : "接着做") : start} <ArrowRight size={16} aria-hidden="true" /></>;
    return (
        <main className="catstv-home" aria-label={english ? "New canvas" : "新建 Canvas"}>
            <section className="catstv-home-scene" aria-label={start} aria-busy={loading}>
                <HomeHorizon gallery={gallery} selected={id} />
                <Link className="catstv-home-hero" to={selectedPath} aria-label={selected
                    ? (english ? `Open ${title}` : `打开${title}`)
                    : (english ? "New blank canvas" : "新建空白画布")}>
                    <HomePreview key={id} id={id} nodes={displayNodes} />
                </Link>
                <RecentCanvases projects={projects} gallery={gallery} selected={projects.indexOf(selected)}
                    disabled={saving || loading} onSelect={next => { setSelectionId(next); setDraftError(false); }} />
                <div className="catstv-home-resume-copy" key={id}>
                    {!loading && activity.length > 0 && !isEmbeddedRuntime() ? <HomeGenerationActivity activity={activity} selected={id} english={english} /> : <div className="catstv-home-status" aria-live="polite">
                        {selected ? <time dateTime={selected.updatedAt}>{lastEdited(selected.updatedAt, english)}</time>
                            : loading ? (english ? "Loading recent canvases" : "正在读取最近画布")
                                : (english ? "Create your first canvas" : "创建第一张画布")}
                    </div>}
                    <div className="catstv-home-prompt">
                        {!draft && !voicePreview && <h1>{selectedActivity
                            ? english ? <>View the {homeCreationKind(selectedActivity, true).toLowerCase()} task in <span><b>{title}</b></span></>
                                : <>查看<span><b>{title}</b></span>的{homeCreationKind(selectedActivity, false)}任务</>
                            : <ResumeHint id={id} title={label} nodes={nodes} />}</h1>}
                        {!isEmbeddedRuntime() && <textarea ref={promptRef} aria-label={prompt} rows={1} disabled={loading || saving}
                            placeholder={prompt} readOnly={listening} value={[draft, voicePreview].filter(Boolean).join(" ")} onChange={event => updateDraft(event.target.value)}
                            onKeyDown={event => {
                                if (listening || event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
                                event.preventDefault();
                                void resume();
                            }} />}
                    </div>
                </div>
                <div className="catstv-home-actions">
                    <Link className="catstv-home-start" to={blankCanvas}>{english ? "Start with a blank canvas" : "从空白画布开始"} <ArrowRight size={14} aria-hidden="true" /></Link>
                    <div className="catstv-home-action-group">
                        {!isEmbeddedRuntime() && <VoiceRecordingButton key={id} onPreview={setVoicePreview} className="catstv-home-mic" disabled={saving || loading}
                            onTranscribed={value => updateDraft([draft, value].filter(Boolean).join(" "))} />}
                        {listening || draft.trim() || loading || saving
                            ? <button type="button" className="catstv-home-continue" disabled={listening || saving || loading} onClick={() => void resume()}>{action}</button>
                            : <Link className="catstv-home-continue" to={selectedPath}>{action}</Link>}
                    </div>
                </div>
                {draftError && <p role="alert">{english ? "Couldn’t save. Your draft is still here. Please try again." : "暂时无法保存，请重试。输入内容仍保留在这里。"}</p>}
            </section>
        </main>
    );
}
