import { useState } from "react";
import { Button, Checkbox, Input } from "antd";
import { FolderOpen, GitBranch, RefreshCw, Trash2 } from "lucide-react";
import { AppModal } from "@/components/ui/product/app-modal";
import { discoverGitHubSkills } from "@/services/api/skills";
import { catalogIdeas, externalIdeas, featured, githubAddress, installedSkill, type Source } from "./catalog";
import type { LibraryState } from "./use-library";

export function Sources({ state, close, view, upload, paste }: {
    state: LibraryState; close: () => void; view: (repo: string) => void; upload: () => void; paste: () => void;
}) {
    const [url, setUrl] = useState("");
    const [preview, setPreview] = useState<Source>();
    const [chosen, setChosen] = useState<string[]>([]);
    const [error, setError] = useState("");
    const { library, busy, run, skills } = state;
    const candidates = preview ? catalogIdeas(preview) : [];
    const selected = candidates.filter(item => chosen.includes(item.id) && !installedSkill(item, skills));
    const curated = [...featured, ...externalIdeas];
    const repos = [...new Set(curated.map(item => item.repo))];

    function scan(input: string) {
        void run("扫描", async () => {
            setError("");
            setChosen([]);
            setPreview(undefined);
            try {
                const address = githubAddress(input);
                setUrl(address);
                const data = await discoverGitHubSkills(address);
                setPreview({ ...data, url: address, checked: Date.now() });
            } catch (e) { setError(e instanceof Error ? e.message : "读取失败，请检查仓库地址"); }
        });
    }

    return <AppModal open title="管理来源" width={650} scrollBody onCancel={close} closable={!busy}
        maskClosable={!busy} keyboard={!busy} footer={preview ? <>
            {state.notice && <div className="inspiration-status" role="status">{state.notice}
                {busy === "安装" && selected.length > 1 && <Button type="link" onClick={state.stopBatch}>停止后续安装</Button>}
            </div>}
            <Button disabled={!!busy} onClick={() => { state.clearNotice(); setPreview(undefined); }}>返回</Button>
            <Button disabled={!!busy} onClick={() => state.saveSource(preview, () => view(preview.repo))}>添加到灵感库</Button>
            <Button type="primary" loading={busy === "安装"} disabled={!!busy || !selected.length || !state.canInstall}
                onClick={() => state.add(selected, () => setChosen([]))}>同步并安装所选（{selected.length}）</Button>
        </> : null}>
        <div className="inspiration-sources">
            <h3>GitHub 公开仓库</h3>
            <form onSubmit={e => { e.preventDefault(); scan(url); }}>
                <Input value={url} prefix={<GitBranch size={16} />} disabled={!!busy} aria-label="GitHub 仓库地址"
                    placeholder="owner/repo 或 https://github.com/…" onChange={e => { setUrl(e.target.value); setPreview(undefined); setError(""); state.clearNotice(); }} />
                <Button htmlType="submit" type="primary" disabled={!url.trim() || !!busy} loading={busy === "扫描"}>预览来源</Button>
            </form>
            {(error || (!preview && state.notice)) && <p role="alert">{error || state.notice}</p>}
            {preview ? <>
                <h3>{preview.repo} · {candidates.length} 个 Skill</h3>
                <p>添加来源会保存整个目录。同步并安装所选会将勾选的技能包保存到「我的 Skill」，不订阅来源。请先核对作者、内容与使用条件。</p>
                {candidates.map(item => {
                    const installed = !!installedSkill(item, skills);
                    return <div className="inspiration-source" key={item.id}>
                        <Checkbox aria-label={item.title} disabled={installed || !!busy} checked={chosen.includes(item.id) || installed}
                            onChange={e => setChosen(e.target.checked ? [...chosen, item.id] : chosen.filter(id => item.id !== id))} />
                        <div><a target="_blank" rel="noreferrer" href={sourceLink(item)}>{item.title} ↗</a>
                            <p>{item.path || "仓库根目录"} · {item.files} 个文件{installed && " · 已安装"}</p>
                            <details><summary>简介</summary><p>{item.description}</p></details></div>
                    </div>;
                })}
            </> : <>
                <p>支持仓库和分支子目录。预览会下载公开仓库压缩包并读取目录，不会安装或执行技能。</p>
                <h3>网站技能</h3>
                <p>可逐份粘贴网站展示的技能正文与参考文件，也可导入 Markdown 或 ZIP。</p>
                <div className="inspiration-source">
                    <a href="https://flova.tv/en/skill/?tab=featured" target="_blank" rel="noreferrer">Flova 技能广场 ↗</a>
                    <a href="https://jimeng.jianying.com/ai-tool/home/" target="_blank" rel="noreferrer">即梦 ↗</a>
                    <a href="https://www.lovart.ai/" target="_blank" rel="noreferrer">Lovart ↗</a>
                </div>
                <div className="inspiration-source">
                    <Button icon={<FolderOpen size={16}/>} onClick={upload} disabled={!!busy}>导入文件</Button>
                    <Button onClick={paste} disabled={!!busy}>粘贴正文</Button>
                </div>
                {library.sources.length > 0 && <><h3>已添加的来源</h3><p>刷新目录不会安装技能，移除来源不会删除已安装的 Skill。</p></>}
                {library.sources.map(source => <div key={source.url} className="inspiration-source">
                    <div>{source.url.replace("https://github.com/", "")}<p>{source.items.length} 个 Skill · {new Date(source.checked).toLocaleString()} · {source.commit.slice(0, 7)}</p></div>
                    <Button disabled={!!busy} icon={<RefreshCw size={15} />} onClick={() => scan(source.url)}>检查更新</Button>
                    <Button disabled={!!busy} type="text" aria-label={"移除 " + source.repo} icon={<Trash2 size={16} />} onClick={() => state.removeSource(source.url)} />
                </div>)}
                <h3>精选来源</h3><p>{featured.length} 个内置技能包 · {externalIdeas.length} 个外部 Skill 仅提供目录，按需同步安装。</p>
                {repos.map(repo => <div key={repo} className="inspiration-source">
                    <GitBranch size={17}/><div>{repo}<p>{curated.filter(i => i.repo === repo).length} 个精选</p></div>
                    <Button disabled={!!busy} onClick={() => scan(repo)}>预览仓库</Button>
                </div>)}
            </>}
        </div>
    </AppModal>;
}

export function sourceLink(item: { repo: string; commit: string; path: string }) {
    return "https://github.com/" + item.repo + "/tree/" + item.commit + (item.path ? "/" + item.path.split("/").map(encodeURIComponent).join("/") : "");
}
