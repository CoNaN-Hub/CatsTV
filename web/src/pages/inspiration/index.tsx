import { useLocation } from "react-router";
import { PasteSkill } from "./paste";
import { useState, type ReactNode } from "react";
import { Button, Select } from "antd";
import { Heart, Link2, RefreshCw, SlidersHorizontal } from "lucide-react";
import { PaginationBar } from "@/components/layout/workspace-page";
import { Cover } from "./cover";
import { Favorite, Tags } from "./artwork";
import { Detail } from "./detail";
import { SkillInstallModal } from "@/pages/skills/skill-install-modal";
import { installedSkill, matches, type Idea } from "./catalog";
import { useLibrary } from "./use-library";
import { Sources } from "./sources";
import "./inspiration.css";

const filters = ["全部", "内置", "外部", "我的收藏", "已安装"];

export default function Inspiration({ search, query, clear, scroll }: {
    search: ReactNode; query: string; clear: () => void; scroll: () => void;
}) {
    const searchParams = new URLSearchParams(useLocation().search);
    const state = useLibrary();
    const { ideas, library, busy, ready, skills } = state;
    const [mode, setMode] = useState("全部");
    const [category, setCategory] = useState("");
    const [repo, setRepo] = useState("");
    const [size, setSize] = useState(12);
    const [page, setPage] = useState(1);
    const [item, setItem] = useState<Idea>();
    const [dialog, setDialog] = useState<"sources" | "upload" | "paste" | "page" | undefined>(() =>
        searchParams.get("import") === "web" ? "page" : undefined);
    const categories = [...new Set(ideas.map(i => i.category))];
    const sources = [...new Set(ideas.map(i => i.repo))];
    const activeRepo = sources.includes(repo) ? repo : "";
    const activeCategory = categories.includes(category) ? category : "";
    const visible = ideas.filter(i => matches(i, query) && (!activeCategory || i.category === activeCategory) && (!activeRepo || i.repo === activeRepo)
        && (mode === "全部" || (mode === "内置" && i.pack) || (mode === "外部" && i.commit && !i.pack)
            || (mode === "我的收藏" && library.favorites.includes(i.id)) || (mode === "已安装" && installedSkill(i, skills))));
    const current = Math.min(page, Math.max(1, Math.ceil(visible.length / size)));
    function showSource(value: string) {
        setMode("全部"); setRepo(value); setCategory(""); setDialog(undefined); clear(); setPage(1); scroll();
    }

    return <section className="inspiration" aria-label="创作灵感">
        <header>
            <div className="inspiration-title"><h2>灵感库</h2><span>{visible.length === ideas.length ? ideas.length : visible.length + " / " + ideas.length} 个创作 Skill · {sources.length} 个来源</span></div>
            <div className="inspiration-actions">
                <div onInput={() => setPage(1)}>{search}</div>
                <Button disabled={!!busy || !ready} icon={<Link2 size={16}/>} onClick={() => { state.clearNotice(); setDialog("page"); }}>导入网页</Button>
                <Button disabled={!!busy || !ready} icon={<SlidersHorizontal size={16}/>} onClick={() => { state.clearNotice(); setDialog("sources"); }}>管理来源</Button>
                {!!library.sources.length && <Button disabled={!!busy} loading={busy === "同步"} icon={<RefreshCw size={16}/>} onClick={state.sync}>刷新目录</Button>}
            </div>
        </header>
        <div className="inspiration-filters">
            <div>{filters.map(f => <button type="button" key={f} aria-pressed={mode === f} onClick={() => { if (f === "全部") showSource(""); else { clear(); setMode(f); setCategory(""); setRepo(""); setPage(1); } }}>
                {f === "我的收藏" && <Heart size={15}/>} {f}</button>)}</div>
            <div className="idea-selects">
                <Select aria-label="筛选分类" value={activeCategory} popupMatchSelectWidth={false}
                    onChange={value => { setCategory(value); setPage(1); }}
                    options={["", ...categories].map(value => ({ label: value || "全部分类", value }))} />
                <Select aria-label="筛选来源" value={activeRepo} popupMatchSelectWidth={false}
                    onChange={value => { setRepo(value); setPage(1); }}
                    options={["", ...sources].map(value => ({ label: value || "全部来源", value }))} />
            </div>
        </div>
        {!item && !dialog && state.notice && <div className="inspiration-status" role="status">{state.notice}
            <Button type="link" onClick={state.clearNotice}>知道了</Button></div>}
        {state.skillError && <p role="alert">无法读取已安装的 Skill。{state.skillError} <Button onClick={state.retry}>重试</Button></p>}
        <div className="inspiration-grid">
            {visible.slice((current - 1) * size, current * size).map(i => {
                const saved = library.favorites.includes(i.id);
                const added = installedSkill(i, skills);
                return <article key={i.id}>
                    <button type="button" className="idea-open" aria-label={"查看 " + i.title} onClick={() => { state.clearNotice(); setItem(i); }}>
                        <Cover custom={state.library.covers?.[i.id]} item={i} skill={added} badge />
                        <span className="idea-copy">
                            <strong title={i.title}>{i.title}</strong>
                            <span className="idea-description" title={i.description}>{i.description}</span>
                            <Tags item={i} installed={!!added} />
                        </span>
                    </button>
                    <button type="button" className="idea-heart" aria-label={(saved ? "取消收藏 " : "收藏 ") + i.title} aria-pressed={saved}
                        disabled={!ready || !!busy} onClick={() => state.favorite(i.id)}><Favorite saved={saved}/></button>
                </article>;
            })}
        </div>
        {!visible.length && <div className="inspiration-empty">
            <p>{mode === "我的收藏" && !library.favorites.length ? "还没有收藏，点卡片上的爱心即可保存。" : "没有符合条件的灵感"}</p>
            <Button onClick={() => showSource("")}>查看全部</Button>
        </div>}
        <PaginationBar current={current} pageSize={size} total={visible.length} pageSizeOptions={[12, 24, 48]} alwaysShow={visible.length > 12}
            onChange={(n, count) => { setPage(n); setSize(count); scroll(); }} />
        {item && <Detail state={state} item={item} close={() => setItem(undefined)} />}
        {dialog === "sources" && <Sources state={state} close={() => setDialog(undefined)} view={showSource} paste={() => { state.clearNotice(); setDialog("paste"); }} upload={() => setDialog("upload")} />}
        {ready && (dialog === "paste" || dialog === "page") && <PasteSkill fromPage={dialog === "page"} state={state}
            back={() => { state.clearNotice(); setDialog(dialog === "page" ? undefined : "sources"); }}
            done={() => { showSource(""); setMode("已安装"); }} />}
        {dialog === "upload" && <SkillInstallModal open onClose={() => setDialog("sources")}
            onInstalled={skill => { void state.run("导入", () => state.addLocal(skill)); showSource(""); setMode("已安装"); }} />}
    </section>;
}
