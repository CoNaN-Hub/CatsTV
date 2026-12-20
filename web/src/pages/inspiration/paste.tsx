import { getDesktopAppBinding } from "@/services/desktop-runtime";
import { bridgePrefix, parseTapNow } from "./tapnow-library";
import { TapNowBatch } from "./tapnow-batch";
import { sitePrefix, type SiteInfo } from "./site-import";
import { verifyRebuild } from "./rebuild";
import { RebuildPanel } from "./rebuild-panel";
import { extractPage } from "./extract-page";
import { checkReferences, pastedFile, type TextReference } from "./pasted-files";
import { useEffect, useState } from "react";
import { Button, Input } from "antd";
import { AppModal } from "@/components/ui/product/app-modal";
import { type FlovaDetails, installGitHubSkill, installSkillUpload } from "@/services/api/skills";
import type { LibraryState } from "./use-library";

const jimengPage = /^https:\/\/jimeng\.jianying\.com\/ai-tool(?:[/?#]|$)/i;
const lovartSkills = /^https:\/\/(?:www\.)?lovart\.ai\/(?:[\w-]+\/)?skills\/?(?:[?#]|$)/i;

export function PasteSkill({ state, back, done, fromPage }: { fromPage: boolean; state: LibraryState; back: () => void; done: () => void }) {
    const [batch, setBatch] = useState<ReturnType<typeof parseTapNow>>();
    const [input, setInput] = useState("");
    const [github, setGitHub] = useState<Awaited<ReturnType<typeof extractPage>>["github"]>();
    const [flova, setFlova] = useState(false);
    const [tapNow, setTapNow] = useState<{ description: string; local: boolean }>();
    const [site, setSite] = useState<SiteInfo>();
    const [generated, setGenerated] = useState<string[]>([]);
    const [full, setFull] = useState(false);
    const rebuilt = generated.length > 0;
    const reviewFiles = flova || !!tapNow || !!site;
    const [preview, setPreview] = useState(false);
    const [meta, setMeta] = useState<FlovaDetails>();
    function extract(value: string, copyFlova = false) {
        state.run(copyFlova ? "读取附件" : "提取", async () => {
            if (value.startsWith(bridgePrefix)) return setBatch(parseTapNow(value));
            const result = await extractPage(value.trim(), copyFlova);
            setGenerated([]);
            setFull(false);
            setSite("site" in result ? result.site : undefined);
            setTapNow("tapNow" in result ? result.tapNow : undefined);
            setFlova("fromFlova" in result);
            setMeta("flova" in result ? result.flova : undefined);
            setGitHub(result.github);
            setName(result.name);
            setBody(result.body);
            setRefs(result.refs);
            setActive(-1);
            setPreview(true);
        });
    }
    useEffect(() => {
        if (!fromPage || !state.ready || input || preview || state.busy) return;
        const consume = getDesktopAppBinding()?.ConsumeBrowserSkill;
        if (!consume) return;
        const timer = window.setTimeout(() => {
            void consume().then(value => {
                if (!value) return;
                setInput(value);
                extract(value);
            }).catch(() => state.clearNotice());
        }, 0);
        return () => window.clearTimeout(timer);
    }, [fromPage, state.ready, state.busy, input, preview]);
    const link = input.trim().match(/^https:\/\/(?:(?:www\.)?lovart\.ai|jimeng\.jianying\.com)\/\S*$/i)?.[0];
    const lovart = link && lovartSkills.test(link) ? link : "";
    const jimeng = link && jimengPage.test(link) ? link : "";
    const picker = jimeng || lovart;
    const showcase = lovart && new URL(lovart).searchParams.get("showcaseId");
    const [waiting, setWaiting] = useState(false);
    function openPicker() {
        state.clearNotice();
        setWaiting(true);
        window.open(picker, "_blank", "noopener,noreferrer");
    }
    useEffect(() => {
        if (!fromPage || !state.ready || batch || preview || state.busy) return;
        if (input && !link) return;
        function receive(event: Event) {
            if (!(event.target instanceof HTMLTextAreaElement) || !event.target.matches("textarea[data-tapnow-import]")) return;
            if (!(event instanceof CustomEvent) || typeof event.detail !== "string" ||
                (!event.detail.startsWith(sitePrefix) && !event.detail.startsWith(bridgePrefix) && !event.detail.startsWith("# Seedance 2.5 Prompt Copilot\n")) || event.detail.length > 2000000) return;
            if (link && !event.detail.startsWith(sitePrefix)) return;
            event.preventDefault();
            if (!event.detail.startsWith(sitePrefix)) setInput(event.detail);
            extract(event.detail);
        }
        document.addEventListener("cats-tv-tapnow-preview", receive);
        return () => document.removeEventListener("cats-tv-tapnow-preview", receive);
    });
    const [name, setName] = useState("");
    const [body, setBody] = useState("");
    const [refs, setRefs] = useState<TextReference[]>([]);
    const [active, setActive] = useState(-1);
    const current = refs[active];
    const pending = refs.filter(r => !r.body.trim()).length;
    const { missing, error } = checkReferences(body, refs);
    const paths = [...new Set([...refs.filter(f => !f.body.trim()).map(f => f.path), ...missing])];
    const summary = !!site?.summaryOnly && !rebuilt;
    const canRebuild = fromPage && !github && !tapNow && !error && !rebuilt && (summary || (!!body.trim() && paths.length > 0));
    const label = full ? "AI 重建" : "AI 补齐";
    const installed = (tapNow || site || rebuilt) && state.skills.some(skill => skill.skillName === name.trim());
    const [modelLabel, setModelLabel] = useState("");
    const [validation, setValidation] = useState<{
        name: string; body: string; refs: TextReference[]; full: boolean;
        result?: Awaited<ReturnType<typeof verifyRebuild>>; issue?: string;
    }>();
    useEffect(() => {
        if (!rebuilt) return;
        const snapshot = { name, body, refs, full };
        let stale = false;
        const timer = setTimeout(() => {
            verifyRebuild(name, body, refs, full).then(
                result => { if (!stale) setValidation({ ...snapshot, result }); },
                cause => { if (!stale) setValidation({ ...snapshot, issue: cause instanceof Error ? cause.message : "安装包校验失败" }); },
            );
        }, 200);
        return () => { stale = true; clearTimeout(timer); };
    }, [rebuilt, name, body, refs, full]);
    const check = rebuilt && validation?.name === name && validation.body === body &&
        validation.refs === refs && validation.full === full ? validation : undefined;
    const ready = (!rebuilt || !!check?.result) && !installed && (!meta?.needsCopy || rebuilt) && name.trim() && body.trim() && (github || (!missing.length && !error && refs.every(r => r.body.trim()))) && state.canInstall && !state.busy;
    function add(path: string) {
        setRefs([...refs, { path, body: "" }]);
        setActive(refs.length);
    }
    function update(change: Partial<TextReference>) {
        setRefs(refs.map((r, i) => active === i ? { ...r, ...change } : r));
    }
    const labels: Record<string, string> = { cat_mv: "Music / MV", cat_modal: "Models" };
    const tags = [...new Set([...(meta?.models || []), ...(meta?.categories || []).map(c => labels[c] || c.replace(/^cat_/, ""))])];
    function submit() {
        if (!ready) return;
        void state.run("安装", async () => {
            const { skill } = github
                ? await installGitHubSkill({ url: github.url, ref: github.ref, subdir: github.subdir, autoUpdate: false, tag: "creative", isPrivate: true })
                : await installSkillUpload({ file: check?.result?.file ?? await pastedFile(body, refs), sourceType: refs.length ? "zip" : "markdown", name: name.trim(), description: site?.description ?? tapNow?.description ?? meta?.description, tag: "creative", isPrivate: true });
            await state.addLocal(skill, rebuilt ? {
                provider: site?.provider || (flova ? "flova" : "网页"), author: site?.author || meta?.author || site?.provider || "网页",
                tags: [label, ...tags], poster: site?.poster || meta?.poster, video: site?.video || meta?.video,
                flovaId: flova ? new URL(input.trim()).searchParams.get("id") || undefined : undefined,
            } : site ? { provider: site.provider, author: site.author || site.provider, tags: [], poster: site.poster, video: site.video } : tapNow ? { provider: "tapnow", author: "Cat’s TV", tags: ["Seedance 2.5", "适配版"] } : meta && { provider: "flova", author: meta.author, tags, video: meta.video, poster: meta.poster,
                flovaId: new URL(input.trim()).searchParams.get("id") || undefined });
            done();
        });
    }
    if (batch) return <TapNowBatch entries={batch} state={state} back={() => { setBatch(undefined); setInput(""); }} done={done}/>;
    if (fromPage && !preview) return <AppModal open title="从网页导入 Skill" width={620} onCancel={back}
        closable={!state.busy} keyboard={!state.busy} maskClosable={!state.busy} footer={<>
            <Button disabled={!!state.busy} onClick={back}>取消</Button>
            <Button type="primary" disabled={!input.trim() || !!state.busy} loading={!!state.busy} onClick={() => picker ? openPicker() : extract(input)}>
                {jimeng ? "打开即梦选择技能" : lovart ? (showcase ? "打开 Lovart 作品" : "打开 Lovart 选择技能") : "提取并预览"}
            </Button>
        </>}>
        <div className="inspiration-sources">
            {!picker && <p>粘贴公开的 Skill 详情页链接，自动读取正文和可访问的相对路径文本文件。也可以一次粘贴包含文件名的整页文字。</p>}
            <Input.TextArea data-tapnow-import="" aria-label="技能网页或内容" rows={picker ? 2 : 6} placeholder="https://… 或复制网页内容" value={input}
                disabled={!!state.busy} onChange={e => { state.clearNotice(); setWaiting(false); setInput(e.target.value); }}
                onPaste={e => {
                    const value = e.clipboardData.getData("text/plain").trim();
                    if (/^https:\/\/\S+$/i.test(value)) {
                        e.preventDefault();
                        setInput(value);
                        setWaiting(false);
                        state.clearNotice();
                        if (!jimengPage.test(value) && !lovartSkills.test(value)) extract(value);
                    }
                }}/>
            {jimeng ? <section className="lovart-picker" aria-live="polite">
                <strong>{waiting ? "等待即梦传回所选技能" : "请在即梦打开一个技能详情"}</strong>
                <p>点 Chrome 工具栏的 Cat’s TV 扩展，选择「导入 即梦 技能到 Cat’s TV」。如果已打开详情，可直接从扩展导入。</p>
                <p>先预览正文和参考文件。只有简介时，由你决定是否重建。</p>
            </section> : lovart ? <section className="lovart-picker" aria-live="polite">
                <strong>{waiting ? "等待 Lovart 传回所选技能" : showcase ? "已识别 Lovart 作品分享链接" : "这是 Lovart 技能广场，请选择一个作品"}</strong>
                <p>{showcase ? "打开作品后，确认标题。" : "打开广场后，点击想导入的技能卡片。"}地址栏不变也可以提取。</p>
                <p>在作品弹窗打开时，点 Chrome 工具栏的 Cat’s TV 扩展，选择「导入 Lovart 技能到 Cat’s TV」。</p>
                <p>扩展会自动打开已配对的 Cat’s TV 预览。只有简介时，你可以选择是否重建。</p>
                {waiting && <a href={lovart} target="_blank" rel="noreferrer">重新打开 Lovart ↗</a>}
            </section> : <>
            {link && <a href={link} target="_blank" rel="noreferrer">打开技能详情页 ↗</a>}
            <p>Flova 可直接粘贴单条详情链接。动态页面请在同一 Chrome 打开所选技能详情，点击已配对的 Cat’s TV 扩展中的「导入技能」。没有正文时，可核对简介后自行选择是否重建。</p>
            {!input.trim() && <Button type="link" disabled={!!state.busy} onClick={() => window.open("https://jimeng.jianying.com/ai-tool/explore", "_blank", "noopener,noreferrer")}>即梦 · 探索 → 技能 ↗</Button>}
            <Button type="link" disabled={!!state.busy} onClick={async () => {
                const { tapNowUrl } = await import("./tapnow-seedance");
                setInput(tapNowUrl);
                extract(tapNowUrl);
            }}>TapNow · Seedance 2.5 本地适配版</Button>
            </>}
            {state.notice && <p role="alert">{state.notice}</p>}
        </div>
    </AppModal>;
    return <AppModal open title={fromPage ? "核对提取结果" : "粘贴 Skill 正文"} width={reviewFiles ? 920 : 640} scrollBody onCancel={back}
        closable={!state.busy} keyboard={!state.busy} maskClosable={!state.busy} footer={<>
            <Button disabled={!!state.busy} onClick={() => fromPage ? setPreview(false) : back()}>{summary ? "暂不重建" : "返回"}</Button>
            {summary ? null : installed ? <Button type="primary" onClick={done}>查看已安装列表</Button> : (!meta?.needsCopy || rebuilt) && <Button type="primary" disabled={!ready} loading={!!state.busy} onClick={submit}>安装到我的 Skill</Button>}
        </>}>
        <div className="inspiration-sources">
            {github ? <><h3>{name}</h3><p>已定位完整技能目录，共 {github.files} 个文件。将按版本 {github.ref.slice(0, 7)} 安装整个目录。</p>
                <Input.TextArea readOnly rows={13} aria-label="技能正文" value={body}/></> : <>
            {rebuilt && <section role="status" aria-label="完整性检查" style={{ padding: "12px 16px", border: "1px solid #8885", borderRadius: 12 }}>
                <strong>{label} · {site?.provider || (flova ? "Flova" : "网页")} · {modelLabel}</strong>
                <p>{full ? "模型生成正文" : "已保留原正文"} · 参考文件 {refs.length - pending}/{refs.length}</p>
                {!check ? "正在检查文件和安装包…" : check.result
                    ? <><p>✓ 文件引用完整　✓ ZIP 回读一致　✓ SuperAgent 文本格式兼容</p>
                        <small>{check.result.paged && "长文档需分页读取。"}仅检查文件，未运行模型。请核对后再安装。</small></>
                    : <p role="alert">未通过检查 · {check.issue}</p>}
            </section>}
            {site ? <div className="flova-summary">
                {site.video ? <video controls playsInline preload="none" src={site.video} poster={site.poster} aria-label="示例视频"/> : site.poster && <img alt="效果示例" referrerPolicy="no-referrer" src={site.poster}/>}
                <div><strong>{site.provider}{site.author && " · @" + site.author}</strong>
                    <p>{site.description}</p><p>{site.fields?.join(" · ")}</p>
                    {!summary && !rebuilt && <p>已读取{site.rendered ? "网页预览文本" : "SKILL.md"} 和 {refs.length - pending} 份参考文件。{pending ? "还有 " + pending + " 份文件仅有引用，可选择 AI 补齐。" : "外部文档链接保留在正文中。"}</p>}
                </div></div> : tapNow ? <p>{tapNow.local ? "TapNow 市场链接 · 本地适配正文（未获取官网正文）" : "TapNow 网页正文 · Markdown 转写"}<br/>
                参考文件 {refs.length} 份均为 Cat’s TV 独立适配，非官方原文。将安装为私人 Skill。</p> : flova ? <>
                {meta && <div className="flova-summary">
                    {meta.video ? <video controls playsInline preload="none" src={meta.video} poster={meta.poster} aria-label="示例视频"/> :
                        meta.poster && <img alt="技能封面" referrerPolicy="no-referrer" src={meta.poster}/>}
                    <div>{meta.author && "@" + meta.author} {meta.updated > 0 && <small> · {new Date(meta.updated).toLocaleDateString()}</small>}
                        <p>{meta.description}</p>
                        <span className="idea-tags">{tags.map(t => <span key={t}>{t}</span>)}</span>
                    </div>
                </div>}
            </>
                : fromPage ? <p>已提取正文和 {refs.filter(r => r.body.trim()).length} 份参考文件。请核对原网页，未加载的标签内容可能缺失。</p>
                : <p>先粘贴技能正文，再逐份添加参考文件。文件名和路径请与原文保持一致。</p>}
            {installed && <p role="status">同名 Skill 已安装。要保留两个版本，请修改新版本名称。</p>}
            <Input aria-label="技能名称" placeholder="技能名称" value={name} disabled={!!state.busy || (!rebuilt && meta?.needsCopy)} onChange={e => setName(e.target.value)}/>
            {flova && !rebuilt && <div className="inspiration-source">
                <div>参考文件 {refs.length - pending} / {refs.length}
                    {meta?.needsCopy && <p>自动读取附件需在你的 Flova 技能库创建一份停用的私人草稿。不会发布、启用或生成内容。</p>}
                </div>
                {meta?.needsCopy && <Button type="primary" loading={!!state.busy} onClick={() => extract(input, true)}>
                    {state.busy ? "正在读取附件" : "复制到 Flova 并自动读取"}
                </Button>}
            </div>}
            {canRebuild && <RebuildPanel state={state} image={site?.poster || meta?.poster}
                source={{ name, description: site?.description || meta?.description, fields: site?.fields, body, refs, paths }}
                accept={(result, model) => {
                    setModelLabel(model);
                    setFull(summary);
                    setGenerated(result.generated);
                    setName(name.trim() + (summary ? " · AI 重建" : " · AI 补齐"));
                    setBody(result.body); setRefs(result.refs); setActive(-1);
                }}/>}
            {!summary && <div className={reviewFiles ? "flova-review" : undefined}>
            <div className={reviewFiles ? "flova-files" : "inspiration-source flex-wrap"}>
                <Button aria-pressed={!current} disabled={!!state.busy} type={current ? "text" : "default"} onClick={() => setActive(-1)}>SKILL.md</Button>
                {refs.map((ref, i) => <Button key={i} aria-pressed={active === i} disabled={!!state.busy} type={active === i ? "default" : "text"}
                    onClick={() => setActive(i)} title={ref.path}>
                    <span className="truncate">{ref.path.split("/").pop() || "参考文件 " + (i + 1)}</span>{generated.includes(ref.path) && <small>AI</small>}{!ref.body.trim() && <small>{flova ? "待读取" : "待补齐"}</small>}
                </Button>)}
                {!reviewFiles && <Button type="dashed" disabled={!!state.busy} onClick={() => add("")}>添加参考文件</Button>}
            </div>
            <div>
            {current && <div className="inspiration-source">
                <Input aria-label="参考文件路径" placeholder="如 references/guide.md" readOnly={reviewFiles} value={current.path}
                    disabled={!!state.busy} onChange={e => update({ path: e.target.value })}/>
                {!reviewFiles && <Button disabled={!!state.busy} onClick={() => { setRefs(refs.filter((_, i) => i !== active)); setActive(-1); }}>移除</Button>}
            </div>}
            <Input.TextArea key={active} aria-label={current ? "参考文件正文" : "技能正文"} rows={11} readOnly={!!tapNow}
                placeholder={!rebuilt && meta?.needsCopy ? "确认复制后自动读取此文件" : current ? "粘贴参考文件内容" : "粘贴 Markdown 正文"} value={current ? current.body : body}
                disabled={!!state.busy || (!rebuilt && meta?.needsCopy)} onChange={e => current ? update({ body: e.target.value }) : setBody(e.target.value)}/>
            </div></div>}
            {error && <p role="alert">{error}</p>}
            {!!missing.length && <div className="inspiration-source flex-wrap">缺少引用
                {missing.map(path => <Button key={path} disabled={!!state.busy} type="link" title={path}
                    onClick={() => add(path)}><span className="max-w-60 truncate">{path}</span></Button>)}
            </div>}
            </>}
            {state.notice && <p role="status">{state.notice}</p>}
        </div>
    </AppModal>;
}
