import { cleanupOptions, cleanupLabel, useSkillCleanup } from "../skills/use-skill-cleanup";
import { useEffect, useState } from "react";
import { App, Input, Switch, Image, Popconfirm } from "antd";
import { Check, Copy, FileText, Download, Maximize2, Minimize2, Share, Sparkles } from "lucide-react";
import { Link } from "react-router";
import { AppModal } from "@/components/ui/product/app-modal";
import { isEmbeddedRuntime } from "@/lib/embedded-runtime";
import { SkillMarkdown } from "@/pages/skills/skill-detail-drawer";
import { getSkillFile, listSkillFiles } from "@/services/api/skills";
import { installedSkill, type Idea } from "./catalog";
import { getPack, type LibraryState } from "./use-library";
import { sourceLink } from "./sources";
import { CoverEditor } from "./cover";
import { Byline, Favorite, Tags } from "./artwork";
import "./detail.css";

async function loadFiles(item: Idea, id?: string) {
    const contents = new Map<string, string>();
    if (item.pack) {
        const { unzipSync, strFromU8 } = await import("fflate");
        const bytes = new Uint8Array(await (await getPack(item)).arrayBuffer());
        for (const [path, file] of Object.entries(unzipSync(bytes))) contents.set(path, strFromU8(file));
    }
    const paths = item.pack ? [...contents.keys()] : id ? (await listSkillFiles(id)).files.map(f => f.path) : [];
    return { paths, contents };
}

function FileBody({ path, files, id, select }: {
    path: string; files: Awaited<ReturnType<typeof loadFiles>>; id?: string; select: (path: string) => void;
}) {
    const [content, setContent] = useState(files.contents.get(path));
    const [error, setError] = useState("");
    useEffect(() => {
        if (!id || content !== undefined) return;
        let live = true;
        getSkillFile(id, path).then(({ file }) => {
            if (!live) return;
            if (file.binary) setError("此文件不支持文本预览，请在已安装版本中查看。");
            else setContent(file.content);
        }).catch(() => { if (live) setError("文件读取失败，请重新选择。"); });
        return () => { live = false; };
    }, [id, path, content]);
    if (error) return <p role="alert">{error}</p>;
    if (content === undefined) return <p>正在读取文件…</p>;
    if (!/\.md$/i.test(path)) return <pre>{content}</pre>;
    return <SkillMarkdown localOnly source={content} currentPath={path} filePaths={new Set(files.paths)} onNavigate={select}/>;
}

const main = "SKILL.md";
function label(path: string) {
    if (path === main) return "Skill";
    if (/^license/i.test(path)) return "许可";
    if (path.startsWith("references/") || /^(agents|templates)\/.*\.md$/i.test(path)) return "参考文件";
    return "文件";
}

function Reader({ item, id, expanded, expand, text, edit, copy }: {
    item: Idea; id?: string; expanded: boolean; expand: () => void;
    text: string; edit: (value: string) => void; copy: (value: string) => void;
}) {
    const [files, setFiles] = useState<Awaited<ReturnType<typeof loadFiles>>>();
    const [path, select] = useState(main);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        let live = true;
        loadFiles(item, id).then(result => { if (live) setFiles(result); })
            .catch(() => { if (live) setFailed(true); });
        return () => { live = false; };
    }, [item, id]);
    const example = item.example ? "创作示例" : "创作需求";
    const paths = files?.paths.filter(p => p !== main).sort((a, b) => Number(b.startsWith("references/")) - Number(a.startsWith("references/")));
    return <div className="idea-reader">
        <nav aria-label="技能文件">
            {[main, "", ...(paths || [])].map(p =>
                <button type="button" key={p} title={p || example} aria-pressed={path === p} onClick={() => select(p)}>
                    {p ? <span data-main={p === main}>{label(p)}</span> : <Sparkles size={15}/>}
                    <span>{p ? p.split("/").pop() : example}</span>
                </button>)}
        </nav>
        <div className="idea-document">
            <div className="idea-filebar">
                <FileText size={15}/><span title={path}>{path || example}</span>
                {!path && <button type="button" aria-label="复制需求" disabled={!text} onClick={() => copy(text)}><Copy size={15}/></button>}
                <button type="button" aria-label={expanded ? "还原阅读区" : "放大阅读区"} onClick={expand}>
                    {expanded ? <Minimize2 size={15}/> : <Maximize2 size={15}/>}
                </button>
            </div>
            <div className="idea-content" key={path}>
                {!path ? <Input.TextArea aria-label={example} value={text} onChange={e => edit(e.target.value)}
                    placeholder="写下你想完成的创作任务" autoSize={{ minRows: 5 }}/> :
                    failed ? <p role="alert">无法读取技能文件，请重新打开详情。</p> :
                    !files ? <p>正在读取文件…</p> :
                    !item.pack && !id ? <p>尚未同步，安装后可阅读正文和配套文件。 <a
                        href={sourceLink(item).replace("/tree/", "/blob/") + "/SKILL.md"} target="_blank" rel="noreferrer">在 GitHub 阅读原文 ↗</a></p> :
                    <FileBody path={path} files={files} id={id} select={select}/>}
            </div>
        </div>
    </div>;
}

export function Detail({ state, item, close }: { state: LibraryState; item: Idea; close: () => void }) {
    const [text, setText] = useState(item.example);
    const [prefill, setPrefill] = useState(true);
    const [expanded, setExpanded] = useState(false);
    const { message } = App.useApp();
    const added = installedSkill(item, state.skills);
    const stored = installedSkill(item, state.stored);
    const cleanup = useSkillCleanup((skill, operation) => {
        close();
        return state.cleaned(skill, operation);
    });
    const disabled = !state.canInstall || !!state.busy;
    const examples = state.library.examples?.[item.id] || [];
    const saved = state.library.favorites.includes(item.id);
    const link = sourceLink(item);
    const chat = !isEmbeddedRuntime();
    const id = item.pack ? undefined : added?.skillId;
    function copy(value: string) {
        void navigator.clipboard.writeText(value).then(() => message.success("已复制")).catch(() => message.error("无法复制，请手动选取"));
    }
    return <AppModal flush open width={1200} aria-label={item.title} onCancel={close} className="idea-modal"
        keyboard={!state.busy} maskClosable={!state.busy} closable={!state.busy} footer={null}>
        <div className="inspiration-detail" data-expanded={expanded}>
            {!expanded && <div className="idea-hero">
                <CoverEditor key={item.id} item={item} skill={added} state={state}/>
                <div className="idea-summary">
                    <Byline item={item}/>
                    <div className="idea-heading">
                        <h2>{item.title}</h2>
                        {chat && !!text && <label>带入{item.example ? "示例" : "需求"}<Switch checked={prefill} onChange={setPrefill}
                            aria-label="将需求带入 Chat" /></label>}
                    </div>
                    <p>{item.description}</p>
                    <Tags item={item}/>
                    <div className="idea-commands">
                        {chat && <button className="idea-use" type="button" disabled={disabled} onClick={() => state.useInChat(item, prefill ? text : "")}>
                            <Sparkles size={15}/>{state.busy === "创作" ? (added || item.pack ? "正在准备…" : "正在安装…") : "使用 Skill"}</button>}
                        {item.pack && <span className="idea-bundled"><Check size={15}/>已内置</span>}
                        {added && (!item.pack || !chat) && <Link to={"/tools?tab=skills&skillTab=mine&localSkillId=" + encodeURIComponent(added.skillId)}>查看已安装版本</Link>}
                        {!added && (!item.pack || !chat) &&
                            <button className={chat ? undefined : "idea-use"} type="button" disabled={disabled} onClick={() => state.add([item])}>
                                <Download size={15}/>{state.busy === "安装" ? "正在安装…" : stored ? "重新安装" : item.pack ? "添加到我的 Skill" : "同步并安装"}</button>}
                    </div>
                    {added && !added.isAdded && chat ? <small>使用时将重新启用此技能并打开 Chat 草稿。</small> : added || item.pack ? chat && <small>将在 Chat 中新建草稿，不会自动发送。</small>
                        : <small>{chat ? "首次使用会自动安装并打开 Chat 草稿，不会自动发送。" : "安装后可在「我的 Skill」中查看。"}</small>}
                    {added?.sourceCommit && item.commit && added.sourceCommit !== item.commit && <small>本机版本与目录不同，使用时将载入已安装的 {added.sourceCommit.slice(0, 7)} 版本。</small>}
                    {!!examples.length && <div className="skill-examples">
                        <strong>创作示例 · {examples.length}</strong>
                        {examples.map(entry => <div key={entry.id}>
                            <Image width={56} height={56} style={{ objectFit: "contain" }} src={entry.image} alt={entry.title}/>
                            <span title={entry.prompt}>{entry.title}</span>
                            <button type="button" onClick={() => copy(entry.prompt)}>复制提示词</button>
                            <Popconfirm title="从示例中移除这张图？" okText="移除" cancelText="取消" onConfirm={() => state.removeExample(item.id, entry.id)}>
                                <button type="button" disabled={!!state.busy}>移除</button>
                            </Popconfirm>
                        </div>)}
                    </div>}
                    {state.notice && <div role="status">{state.notice}</div>}
                </div>
            </div>}
            <Reader key={id} item={item} id={id} expanded={expanded} expand={() => setExpanded(!expanded)}
                text={text} edit={setText} copy={copy}/>
            <footer>
                <div>{item.commit ? <a href={link} target="_blank" rel="noreferrer">{item.repo} ↗</a> : item.repo}
                    {item.commit && <small>{item.commit.slice(0, 7)}{item.pack && " · MIT"}</small>}
                </div>
                {stored && cleanupOptions(stored).map(op => <button key={op} type="button" disabled={disabled}
                    className={op === "delete" ? "idea-delete" : undefined} onClick={() => cleanup(stored, op)}>{cleanupLabel[op]}</button>)}
                {item.commit && <button type="button" onClick={() => copy(link)}><Share size={14}/>复制链接</button>}
                <button type="button" disabled={!state.ready || !!state.busy} onClick={() => state.favorite(item.id)} aria-pressed={saved}>
                    <Favorite saved={saved}/>{saved ? "已收藏" : "收藏"}</button>
            </footer>
        </div>
    </AppModal>;
}
