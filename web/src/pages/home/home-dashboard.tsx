import { ArrowRight, CirclePlus } from "lucide-react";
import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router";

import { ProjectPreview } from "@/components/canvas/canvas-project-card";
import { VoiceRecordingButton } from "@/components/conversation/voice-recording-button";
import { isEmbeddedRuntime } from "@/lib/embedded-runtime";
import type { CanvasLibrarySummary } from "@/services/api/workspace-data";
import { assistantInputDraftMode, readAssistantInputDraft, saveAssistantInputDraft } from "@/services/assistant-attachments";

const blankCanvas = "/canvas?mode=new";
const applications = "/applications?tab=skills";
const sampleCover = new URL("../../assets/workspace-home/sample-cover.jpg", import.meta.url).href;
const waves = [
    new URL("../../assets/workspace-home/wave-1.svg", import.meta.url).href,
    new URL("../../assets/workspace-home/wave-2.svg", import.meta.url).href,
    new URL("../../assets/workspace-home/wave-3.svg", import.meta.url).href,
];
const templates = [
    { title: "复古", cover: new URL("../../assets/workspace-home/retro.svg", import.meta.url).href },
    { title: "水墨", cover: new URL("../../assets/workspace-home/ink.svg", import.meta.url).href },
    { title: "黑色电影", cover: new URL("../../assets/workspace-home/noir.svg", import.meta.url).href },
    { title: "科幻", cover: new URL("../../assets/workspace-home/sci.svg", import.meta.url).href },
];

function lastEdited(value: string) {
    const minutes = (Date.now() - Date.parse(value)) / 60_000;
    if (!Number.isFinite(minutes) || minutes < 1) return "刚刚编辑过";
    if (minutes < 60) return `${Math.floor(minutes)} 分钟前改过`;
    if (minutes < 1440) return `${Math.floor(minutes / 60)} 小时前改过`;
    return `${Math.floor(minutes / 1440)} 天前改过`;
}

function CanvasCover({ project }: { project: CanvasLibrarySummary }) {
    return <ProjectPreview key={project.id} project={{ id: project.id, nodes: project.previewNodes }} preferLatestImage />;
}

export function HomeDashboard({ projects, loading }: { projects: CanvasLibrarySummary[]; loading: boolean }) {
    const navigate = useNavigate();
    const [selectionId, setSelectionId] = useState<string>();
    const [voiceDraft, setVoiceDraft] = useState("");
    const [saving, setSaving] = useState(false);
    const [draftError, setDraftError] = useState(false);
    const pending = useRef(false);
    const selected = projects.find(project => project.id === selectionId) ?? projects[0];
    const selectedPath = selected ? `/canvas/${encodeURIComponent(selected.id)}` : blankCanvas;
    const title = selected?.title || "未命名画布";

    async function resumeWithDraft() {
        if (!selected || pending.current) return;
        pending.current = true;
        setSaving(true);
        setDraftError(false);
        try {
            const saved = await readAssistantInputDraft(selected.id);
            const text = [saved?.text, voiceDraft.trim()].filter(Boolean).join("\n\n");
            await saveAssistantInputDraft(selected.id, {
                attachments: [], skills: [], ...saved, text, agentMode: assistantInputDraftMode(saved),
            });
            navigate(`${selectedPath}?start=agent`);
        } catch {
            setDraftError(true);
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    return (
        <main className="beeftv-home" aria-label="新建工作区首页">
            <nav className="beeftv-home-modes" aria-label="创作空间">
                <Link to="/" aria-current="page">Canvas</Link>
                <Link to="/create">创作工作区</Link>
            </nav>
            <section className="beeftv-home-scene" aria-label="开始创作" aria-busy={loading}>
                {selected ? (
                    <Link className="beeftv-home-hero" to={selectedPath} aria-label={`打开${title}`}>
                        <div className="beeftv-home-cover"><CanvasCover project={selected} /></div>
                    </Link>
                ) : (
                    <div className="beeftv-home-hero">
                        <div className="beeftv-home-cover">
                            <img className="beeftv-home-sample" src={sampleCover} alt="示例封面：黄昏中的水塔" />
                            <span className="beeftv-home-sample-label">示例封面</span>
                        </div>
                    </div>
                )}
                <div className="beeftv-home-gallery" data-has-recent={Boolean(selected)}>
                    <div className="beeftv-home-wave" aria-hidden="true">
                        {waves.map((wave) => <img key={wave} src={wave} alt="" />)}
                    </div>
                    <Link className="beeftv-home-gallery-label" to="/project">最近项目</Link>
                    <div className="beeftv-home-thumbnails" role="group" aria-label="最近画布">
                        {projects.map((project) => (
                            <button type="button" key={project.id} className="beeftv-home-thumbnail"
                                aria-pressed={project.id === selected?.id} title={project.title}
                                aria-label={project.title || "未命名画布"} disabled={saving}
                                onClick={() => setSelectionId(project.id)}>
                                <CanvasCover project={project} />
                            </button>
                        ))}
                    </div>
                    <Link className="beeftv-home-thumbnail beeftv-home-blank-tile" to={blankCanvas} aria-label="新建空白画布" title="新建空白画布">
                        <CirclePlus size={20} aria-hidden="true" />
                    </Link>
                    <Link className="beeftv-home-template-strip" to={applications} aria-label="浏览模板">
                        {templates.map(template => <img key={template.title} src={template.cover} alt="" title={template.title} />)}
                        <span className="beeftv-home-gallery-label">模板</span>
                    </Link>
                </div>
                {selected ? (
                    <div className="beeftv-home-resume-copy">
                        <time dateTime={selected.updatedAt}>{lastEdited(selected.updatedAt)}</time>
                        <h1>接着做 <span title={title}>{selected.id === projects[0]?.id ? "上次那张画布" : title}</span></h1>
                    </div>
                ) : (
                    <div className="beeftv-home-resume-copy">
                        <h1>{loading ? "正在读取最近画布" : "创建第一张画布"}</h1>
                    </div>
                )}
                <div className="beeftv-home-actions">
                    <Link className="beeftv-home-start" to={blankCanvas}>从空白画布开始 <ArrowRight size={14} aria-hidden="true" /></Link>
                    {selected ? <div className="beeftv-home-action-group">
                        {!isEmbeddedRuntime() ? <VoiceRecordingButton className="beeftv-home-mic" disabled={saving} onTranscribed={setVoiceDraft} /> : null}
                        {voiceDraft.trim()
                            ? <button type="button" className="beeftv-home-continue" disabled={saving} onClick={() => void resumeWithDraft()}>接着做 <ArrowRight size={16} aria-hidden="true" /></button>
                            : <Link className="beeftv-home-continue" to={selectedPath}>接着做 <ArrowRight size={16} aria-hidden="true" /></Link>}
                    </div> : null}
                    {voiceDraft && selected ? <label className="beeftv-home-voice-draft">语音草稿
                        <textarea rows={2} value={voiceDraft} disabled={saving} onChange={event => setVoiceDraft(event.target.value)} />
                    </label> : null}
                    {draftError ? <p role="alert">语音草稿暂时无法保存，请重试。</p> : null}
                </div>
            </section>
        </main>
    );
}
